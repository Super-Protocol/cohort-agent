import {
  type DeploymentEvidencePayload,
  type VerifyErr,
  type VerifyResult,
  verifyHostname,
} from '@super-protocol/swarm-attestation';
import { hexDigest, sha256OfText } from './hash.js';
import { IDENTITY_PATH, verifyIdentityDocument } from './identity.js';
import { PinnedChannel, type PinnedChannelOptions, PinViolationError } from './pinned-channel.js';
import { encodeSignerBinding, nullReceiptEmitter, type ReceiptEmitter } from './receipts.js';
import type { ModelEndpointTrust, PackPeer, TrustStore } from './trust-pack.js';
import {
  type AttestationReason,
  type AttestationRefused,
  type AttestationStage,
  type AttestationVerdict,
  blocked,
  errored,
  type VerifiedPeer,
} from './types.js';
import { VerdictCache } from './verdict-cache.js';

const EVIDENCE_PATH = '/.well-known/swarm-evidence';

/** Producers republish every 60 s, so five minutes of tolerance has headroom (ADR-001 item 1). */
export const DEFAULT_MAX_BUNDLE_AGE_MS = 5 * 60_000;
export const DEFAULT_VERDICT_CACHE_TTL_MS = 30_000;

export interface PeerVerifierOptions {
  /** The only source of roots and approved digests. */
  trust: TrustStore;
  receipts?: ReceiptEmitter;
  maxBundleAgeMs?: number;
  verdictCacheTtlMs?: number;
  now?: () => number;
  /**
   * How a channel to a peer is opened. The default is a plain `PinnedChannel` on port 443;
   * tests pass ports and their own CA. There is no option here that weakens a check.
   */
  channelOptions?: (hostname: string) => Partial<PinnedChannelOptions>;
}

/**
 * Before this node sends anything to a peer (ADR-001 item 1, architecture section 2.3).
 *
 * One pass over a peer: pin the TLS leaf, verify the Deployment Evidence served on that very
 * channel against the roots the privacy officer pinned, check the digest is approved for that
 * peer on that cloud build, and check the identity document served on the same channel is
 * signed by the receipt key it lists and names the same hostname and digest. Every step emits
 * a receipt span. Any failure is `BLOCKED` and the session sends no A2A message.
 *
 * `requireHardwareBoundSigner` is on for every peer and is not an option: a signature from a
 * signer that is not bound to measured hardware means "a holder of this cloud's PKI token",
 * which is not what the claim says. The Confidential Router is the single waived endpoint and
 * has its own entry point (`verifyModelEndpoint`), so no peer path can reach the waiver.
 */
export class PeerVerifier {
  readonly #trust: TrustStore;
  readonly #receipts: ReceiptEmitter;
  readonly #maxBundleAgeMs: number;
  readonly #now: () => number;
  readonly #cache: VerdictCache;
  readonly #channelOptions: (hostname: string) => Partial<PinnedChannelOptions>;
  readonly #channels = new Map<string, PinnedChannel>();

  constructor(options: PeerVerifierOptions) {
    this.#trust = options.trust;
    this.#receipts = options.receipts ?? nullReceiptEmitter;
    this.#maxBundleAgeMs = options.maxBundleAgeMs ?? DEFAULT_MAX_BUNDLE_AGE_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#cache = new VerdictCache(options.verdictCacheTtlMs ?? DEFAULT_VERDICT_CACHE_TTL_MS);
    this.#channelOptions = options.channelOptions ?? (() => ({}));
  }

  /** Verifies a Cohort Agent peer. */
  async verifyPeer(hostname: string): Promise<AttestationVerdict> {
    const peer = this.#trust.peer(hostname);
    if (!peer) {
      return errored(
        hostname,
        'pre-check',
        'pack.peer-not-in-pack',
        `${hostname} is not a peer in this organization's pack, so there is nothing to verify it against`,
      );
    }
    return this.#run(peer, { requireHardwareBoundSigner: true });
  }

  /**
   * Verifies the Confidential Router's endpoint (architecture section 5.3).
   *
   * Same pinned channel, pinned root, approved digest and freshness checks as a peer. The
   * hardware-bound signer requirement is waived for this endpoint only — it runs on frozen
   * production whose evidence signer is not hardware-bound today — and the observed binding is
   * recorded so `verify` prints what it actually was.
   */
  async verifyModelEndpoint(): Promise<AttestationVerdict> {
    const endpoint: ModelEndpointTrust | null = this.#trust.modelEndpoint;
    if (!endpoint) {
      return errored('', 'pre-check', 'pack.peer-not-in-pack', 'the organization pack declares no model endpoint');
    }
    // Not a peer organization and never rendered as a node card, so the display
    // name is the one this package can state about it rather than a pack value.
    return this.#run(
      { ...endpoint, organization: 'super-protocol', displayName: 'Confidential Router' },
      { requireHardwareBoundSigner: false },
    );
  }

  /** The channel a verified peer is reachable on — the A2A client's transport for the session. */
  channelFor(hostname: string): PinnedChannel | null {
    const channel = this.#channels.get(hostname);
    return channel?.usable ? channel : null;
  }

  /** Drops the channel and every verdict for a peer; the handshake starts over from TLS. */
  async discard(hostname: string): Promise<void> {
    this.#cache.forget(hostname);
    const channel = this.#channels.get(hostname);
    this.#channels.delete(hostname);
    await channel?.close();
  }

  async close(): Promise<void> {
    const channels = [...this.#channels.values()];
    this.#channels.clear();
    this.#cache.clear();
    await Promise.all(channels.map((channel) => channel.close()));
  }

  async #run(peer: PackPeer, options: { requireHardwareBoundSigner: boolean }): Promise<AttestationVerdict> {
    const { hostname } = peer;

    const roots = this.#trust.rootsFor(peer.cloud);
    if (roots.length === 0) {
      return this.#refuse(
        errored(
          hostname,
          'pre-check',
          'pack.no-root-for-cloud',
          `no attestation root is pinned for ${peer.cloud}, so evidence from ${hostname} cannot be trusted`,
        ),
      );
    }
    const approvedDigests = this.#trust.approvedDigests(hostname, peer.cloudBuild);
    if (approvedDigests.length === 0) {
      return this.#refuse(
        errored(
          hostname,
          'pre-check',
          'pack.no-approved-digests',
          `the pack approves no digest for ${hostname} on cloud build ${peer.cloudBuild}`,
        ),
      );
    }

    const channel = this.#channel(hostname);

    // A live channel already carries the leaf it was pinned to, so a repeat check inside the
    // cache window needs no network at all.
    const pinnedBefore = channel.fingerprint;
    if (pinnedBefore) {
      const cached = this.#cache.find(hostname, pinnedBefore, this.#now());
      // A verdict reached under the model endpoint's waiver must not satisfy a peer check, so
      // the cache is only consulted when what was observed still meets what is being asked for.
      const strongEnough = !options.requireHardwareBoundSigner || cached?.signerBinding.hardwareBound === true;
      if (cached && strongEnough && approvedDigests.includes(cached.evidenceDigest)) {
        return { outcome: 'VERIFIED', peer: cached };
      }
    }

    // 1. The evidence bundle, fetched over the channel whose leaf is pinned by this request.
    const fetched = await this.#fetchJson(channel, `${channel.origin}${EVIDENCE_PATH}`, 'tls-pin');
    if ('refusal' in fetched) return this.#refuse(fetched.refusal);

    const tlsFingerprint = channel.fingerprint;
    const tlsLeafPem = channel.leafPem;
    if (!tlsFingerprint || !tlsLeafPem) {
      return this.#refuse(
        blocked(hostname, 'tls-pin', 'pin.not-established', 'the channel reported no TLS leaf to pin to'),
      );
    }
    this.#receipts.emit({
      name: 'handshake.peer.tls',
      attributes: { 'peer.hostname': hostname, 'peer.tls_fingerprint': tlsFingerprint },
    });

    // 2. The platform verifier, over the bytes this channel received and the leaf it is pinned
    //    to. It is handed those exact bytes rather than a second fetch: re-requesting the
    //    bundle would be a second observation of a host that is allowed to change between the
    //    two, which is the gap this design closes.
    let result: VerifyResult;
    try {
      result = await verifyHostname({
        hostname,
        observedTlsFingerprint: tlsFingerprint,
        trustedRoots: roots,
        maxBundleAge: this.#maxBundleAgeMs,
        requireHardwareBoundSigner: options.requireHardwareBoundSigner,
        fetcher: replayFetcher(`https://${hostname}${EVIDENCE_PATH}`, fetched.body),
        now: new Date(this.#now()),
      });
    } catch (error) {
      return this.#refuse(
        errored(hostname, 'evidence', 'engine.failure', `the verifier threw: ${(error as Error).message}`),
      );
    }

    if (!result.ok) {
      return this.#refuse(blocked(hostname, 'evidence', reasonForVerifyError(result), result.reason));
    }
    if (result.kind !== 'DeploymentEvidence') {
      return this.#refuse(
        blocked(
          hostname,
          'evidence',
          'evidence.wrong-kind',
          `${hostname} publishes ${result.kind}, not deployment evidence`,
        ),
      );
    }

    const payload = result.payload as DeploymentEvidencePayload;
    const evidenceBundleHash = await sha256OfText(fetched.body);
    this.#receipts.emit({
      name: 'handshake.peer.evidence',
      attributes: {
        'peer.hostname': hostname,
        'peer.evidence_digest': hexDigest(payload.evidenceDigest),
        'peer.root_fingerprint': result.matchedRoot.fingerprint,
        'peer.signer_binding': encodeSignerBinding(result.signerBinding),
        'peer.bundle_issued_at': payload.issuedAt,
        'peer.evidence_bundle_hash': evidenceBundleHash,
      },
    });

    // 3. The digest must be one the privacy officer approved for this peer on this cloud build.
    const observedDigest = hexDigest(payload.evidenceDigest);
    if (observedDigest === '') {
      return this.#refuse(
        blocked(
          hostname,
          'digest',
          'digest.malformed',
          `evidence digest ${String(payload.evidenceDigest)} is neither hex nor sha256/<base64url>`,
        ),
      );
    }
    const digestApproved = approvedDigests.includes(observedDigest);
    this.#receipts.emit({
      name: 'handshake.peer.digest',
      attributes: {
        'peer.hostname': hostname,
        'peer.expected_digests': approvedDigests,
        'peer.observed_digest': observedDigest,
        'peer.cloud_build': peer.cloudBuild,
        decision: digestApproved ? 'approved' : 'refused',
      },
    });
    if (!digestApproved) {
      return this.#refuse(
        blocked(
          hostname,
          'digest',
          'digest.not-approved',
          `${hostname} attests to ${observedDigest}, which this organization has not approved for cloud build ${peer.cloudBuild}`,
        ),
      );
    }

    // 4. The identity document, over the same channel: who the keys of this deployment are.
    const identityFetch = await this.#fetchJson(channel, `${channel.origin}${IDENTITY_PATH}`, 'identity');
    if ('refusal' in identityFetch) return this.#refuse(identityFetch.refusal);

    let parsedIdentity: unknown;
    try {
      parsedIdentity = JSON.parse(identityFetch.body);
    } catch (error) {
      return this.#refuse(
        blocked(
          hostname,
          'identity',
          'identity.malformed',
          `identity document is not JSON: ${(error as Error).message}`,
        ),
      );
    }

    const identity = await verifyIdentityDocument({ raw: parsedIdentity });
    if (!identity.ok) {
      return this.#refuse(
        blocked(
          hostname,
          'identity',
          identity.reason === 'malformed' ? 'identity.malformed' : 'identity.signature',
          identity.detail,
        ),
      );
    }
    if (identity.document.hostname !== hostname) {
      return this.#refuse(
        blocked(
          hostname,
          'identity',
          'identity.hostname-mismatch',
          `identity document served on ${hostname} names ${identity.document.hostname}`,
        ),
      );
    }
    if (hexDigest(identity.document.evidenceDigest) !== observedDigest) {
      return this.#refuse(
        blocked(
          hostname,
          'identity',
          'identity.digest-mismatch',
          `identity document names digest ${identity.document.evidenceDigest} where the evidence attests to ${observedDigest}`,
        ),
      );
    }

    this.#receipts.emit({
      name: 'handshake.peer.identity',
      attributes: {
        'peer.hostname': hostname,
        'peer.identity_hash': identity.identityHash,
        'peer.identity_key_kid': identity.document.keys.identity.kid,
        'peer.receipt_key_kid': identity.document.keys.receipt.kid,
      },
    });

    const verified: VerifiedPeer = {
      hostname,
      tlsFingerprint,
      tlsLeafPem,
      evidenceDigest: observedDigest,
      cloud: peer.cloud,
      cloudBuild: peer.cloudBuild,
      rootFingerprint: result.matchedRoot.fingerprint,
      rootName: result.matchedRoot.name,
      signerBinding: result.signerBinding,
      bundleIssuedAt: payload.issuedAt,
      evidenceBundleHash,
      evidenceBundleJson: fetched.body,
      identity: identity.document,
      identityHash: identity.identityHash,
      verifiedAt: new Date(this.#now()).toISOString(),
    };
    this.#cache.set(verified, this.#now());
    return { outcome: 'VERIFIED', peer: verified };
  }

  #channel(hostname: string): PinnedChannel {
    const existing = this.#channels.get(hostname);
    if (existing?.usable) return existing;
    if (existing) {
      // A discarded channel is never reused: the handshake restarts from the TLS step.
      void existing.close();
      this.#cache.forget(hostname);
    }
    const channel = new PinnedChannel({ hostname, ...this.#channelOptions(hostname) });
    this.#channels.set(hostname, channel);
    return channel;
  }

  async #fetchJson(
    channel: PinnedChannel,
    url: string,
    stage: AttestationStage,
  ): Promise<{ body: string } | { refusal: AttestationRefused }> {
    try {
      const response = await channel.fetch(url, { headers: { accept: 'application/json' } });
      if (!response.ok) {
        return {
          refusal: blocked(
            channel.hostname,
            stage,
            stage === 'identity' ? 'identity.fetch' : 'evidence.fetch',
            `unexpected status ${response.status} from ${url}`,
          ),
        };
      }
      return { body: await response.text() };
    } catch (error) {
      if (error instanceof PinViolationError) {
        return {
          refusal: blocked(channel.hostname, 'tls-pin', 'pin.leaf-changed', error.message),
        };
      }
      return {
        refusal: blocked(
          channel.hostname,
          stage,
          stage === 'identity' ? 'identity.fetch' : 'pin.transport',
          `${url} could not be read: ${(error as Error).message}`,
        ),
      };
    }
  }

  /** A refusal is a receipt too: the outcome span is what the dashboard and `verify` read. */
  #refuse(refusal: AttestationRefused): AttestationRefused {
    this.#receipts.emit({
      name: 'handshake.outcome',
      attributes: {
        outcome: refusal.outcome,
        stage: refusal.stage,
        reason: refusal.reason,
        'peer.hostname': refusal.hostname,
      },
    });
    return refusal;
  }
}

/**
 * Serves the verifier the bytes already received on the pinned channel.
 *
 * `verifyHostname` builds `https://<hostname>/.well-known/swarm-evidence`; the channel may have
 * fetched it on a non-default port (local processes in the e2e tests), so the URL the verifier
 * asks for is the one checked here, and nothing else is answered.
 */
function replayFetcher(expectedUrl: string, body: string): typeof fetch {
  return async (input) => {
    const requested = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (requested !== expectedUrl) {
      throw new Error(`the verifier asked for ${requested}, which this channel never fetched`);
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const STALE_BUNDLE = /exceeds maxBundleAge|in the future/;

function reasonForVerifyError(result: VerifyErr): AttestationReason {
  switch (result.stage) {
    case 'fetch':
      return 'evidence.fetch';
    case 'cert-chain':
      return 'evidence.cert-chain';
    case 'untrusted-root':
      return 'evidence.untrusted-root';
    case 'jws':
      // Freshness failures share the `jws` stage with signature failures upstream; the two
      // read very differently on screen, so they are separated here.
      return STALE_BUNDLE.test(result.reason) ? 'evidence.stale' : 'evidence.jws';
    case 'tls-fingerprint':
      return 'evidence.tls-fingerprint';
    case 'signer-binding':
      return 'evidence.signer-not-hardware-bound';
    default:
      return 'engine.failure';
  }
}
