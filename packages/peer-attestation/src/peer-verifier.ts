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
import type { IdentityProviderTrust, ModelEndpointTrust, PackPeer, TrustStore } from './trust-pack.js';
import {
  type AttestationReason,
  type AttestationRefused,
  type AttestationStage,
  type AttestationVerdict,
  blocked,
  type EndpointVerdict,
  errored,
  type InspectedPeer,
  type VerifiedEndpoint,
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
 *
 * The identity step is the other difference, and it is a difference in kind rather than a second
 * waiver: `identity.json` is **this application's** document, and the Router is a model endpoint
 * that does not run this application and serves no such path. So `verifyModelEndpoint` stops at
 * the platform's own evidence and answers with a `VerifiedEndpoint`, which carries no identity and
 * therefore cannot be mistaken for a peer anywhere the type is read (SUP-1248).
 */
export class PeerVerifier {
  readonly #trust: TrustStore;
  readonly #receipts: ReceiptEmitter;
  readonly #maxBundleAgeMs: number;
  readonly #now: () => number;
  readonly #cache: VerdictCache;
  /** Model endpoints, which verify to a `VerifiedEndpoint` and have no identity document. */
  readonly #endpoints: VerdictCache<VerifiedEndpoint>;
  readonly #channelOptions: (hostname: string) => Partial<PinnedChannelOptions>;
  readonly #channels = new Map<string, PinnedChannel>();

  constructor(options: PeerVerifierOptions) {
    this.#trust = options.trust;
    this.#receipts = options.receipts ?? nullReceiptEmitter;
    this.#maxBundleAgeMs = options.maxBundleAgeMs ?? DEFAULT_MAX_BUNDLE_AGE_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#cache = new VerdictCache(options.verdictCacheTtlMs ?? DEFAULT_VERDICT_CACHE_TTL_MS);
    this.#endpoints = new VerdictCache<VerifiedEndpoint>(options.verdictCacheTtlMs ?? DEFAULT_VERDICT_CACHE_TTL_MS);
    this.#channelOptions = options.channelOptions ?? (() => ({}));
  }

  /** Verifies a Cohort Agent peer: the platform's evidence, then this application's identity. */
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

    const cached = this.#cachedPeer(hostname, true);
    if (cached !== null) return { outcome: 'VERIFIED', peer: cached };

    const verdict = await this.#run(peer, { requireHardwareBoundSigner: true });
    if (verdict.outcome !== 'VERIFIED') return verdict;

    const identified = await this.#identify(verdict.endpoint);
    if (identified.outcome !== 'VERIFIED') return this.#refuse(identified);
    this.#cache.set(identified.peer, this.#now());
    return identified;
  }

  /**
   * Verifies the Confidential Router's endpoint (architecture section 5.3).
   *
   * Same pinned channel, pinned root, approved digest and freshness checks as a peer, and two
   * differences. The hardware-bound signer requirement is waived for this endpoint only — it runs
   * on frozen production whose evidence signer is not hardware-bound today — and the observed
   * binding is recorded so `verify` prints what it actually was. And no identity document is
   * asked for: `identity.json` is this application's document and the endpoint does not run this
   * application, so the answer is a `VerifiedEndpoint`, which is not a peer and cannot be read as
   * one.
   */
  async verifyModelEndpoint(declared?: ModelEndpointTrust): Promise<EndpointVerdict> {
    /* The caller's endpoint where it has one, and the pack's otherwise. An officer
       may move the endpoint through the operator console (ADR-010 §5.2), and the
       settings in force are the node's answer to where it is; the pack's value is
       generation 0 of those settings and stays the default for every caller that
       has no settings to read — the handshake suites, and any node built before
       there was a console. Whichever it is, the pass is the same pass: the roots
       are the officer's pinned ones and the digest has to be one the pack
       approves, so a hostname nobody approved is refused here exactly as a peer
       would be. */
    const endpoint: ModelEndpointTrust | null = declared ?? this.#trust.modelEndpoint;
    if (!endpoint) {
      return errored('', 'pre-check', 'pack.peer-not-in-pack', 'the organization pack declares no model endpoint');
    }

    const cached = this.#cachedEndpoint(endpoint);
    if (cached !== null) return { outcome: 'VERIFIED', endpoint: cached };

    // Not a peer organization and never rendered as a node card, so the display
    // name is the one this package can state about it rather than a pack value.
    const verdict = await this.#run(
      { ...endpoint, organization: 'super-protocol', displayName: 'Confidential Router' },
      { requireHardwareBoundSigner: false },
    );
    if (verdict.outcome === 'VERIFIED') this.#endpoints.set(verdict.endpoint, this.#now());
    return verdict;
  }

  /**
   * The organization's identity provider, on the pinned channel (ADR-010 §6).
   *
   * The provider is a deployment like any other: it runs in its own cluster
   * space with Deployment Evidence of its own, and an organization that pins
   * that evidence has said which version of it may authorize a change. This is
   * the check that sentence stands on — the same pinned leaf, the same pinned
   * root and the same digest comparison a peer gets, so a Keycloak replaced by
   * one that serves the same issuer and a key set the node can read is refused
   * before a single key is read from it.
   *
   * Three things make it not a peer, and each is a difference in kind:
   *
   * 1. **No identity document.** `identity.json` is this application's document
   *    and the provider does not run this application, so the answer is a
   *    `VerifiedEndpoint` — which carries no identity and cannot be read as a
   *    peer anywhere the type is checked.
   * 2. **The hardware-bound signer requirement is waived**, as it is for the
   *    Confidential Router and for the same reason: the provider is the
   *    `organization-identity` listing on clouds whose evidence signer is at the
   *    platform's floor (ADR-010 Q16 — an RS256 JWS bound to the TLS leaf, with
   *    `rootCaTeeQuote.status: not-implemented`). The binding observed is
   *    carried out on the verdict so the caller reports what it actually was.
   * 3. **Its approved digest is the caller's**, not an `approvedDigests` entry:
   *    the provider is a field of the signed settings document, which an officer
   *    may move (§5.4), and the pin moves with it. `declared` is therefore the
   *    settings' provider where there are settings, and the pack's generation 0
   *    where there are not — exactly as `verifyModelEndpoint` reads the endpoint.
   *
   * No verdict is cached and the channel is dropped first, which is the opposite
   * of what a handshake wants and the only correct answer here: the caller asks
   * this question at the moment it is about to read the provider's key set, and
   * an answer reached thirty seconds ago would be an answer about a deployment
   * that has had thirty seconds to be replaced.
   *
   * What it does **not** prove is which socket the keys then arrive on: the node
   * reads discovery and JWKS with `jose`'s own `fetch` to the same host, not over
   * this channel, so the claim is "the deployment at this hostname attested to the
   * approved digest when its keys were last read" and not "these bytes came off the
   * attested channel". Written down as a residual in ADR-010 §6 rather than
   * rounded up.
   */
  async verifyIdentityProvider(declared?: IdentityProviderTrust): Promise<EndpointVerdict> {
    const provider: IdentityProviderTrust | null = declared ?? this.#trust.identityProvider;
    if (!provider) {
      return errored(
        '',
        'pre-check',
        'pack.peer-not-in-pack',
        'this organization pins no deployment evidence for its identity provider',
      );
    }

    const approved = hexDigest(provider.digest);
    if (approved === '') {
      return errored(
        provider.hostname,
        'pre-check',
        'pack.no-approved-digests',
        `the pinned digest ${String(provider.digest)} of identity provider ${provider.hostname} is neither hex nor sha256/<base64url>`,
      );
    }

    await this.discard(provider.hostname);

    return await this.#run(
      {
        hostname: provider.hostname,
        cloud: provider.cloud,
        cloudBuild: provider.cloudBuild,
        // Not a peer organization and never drawn as a node card, so these are
        // what this package can state about it rather than pack values.
        organization: 'identity-provider',
        displayName: 'Identity provider',
      },
      {
        requireHardwareBoundSigner: false,
        approvedDigests: [approved],
        receipts: nullReceiptEmitter,
      },
    );
  }

  /**
   * What a host is running, with nothing applied (ADR-010 §4.4).
   *
   * The officer's own look at a version before they approve it, and the one
   * entry point whose digest verdict is **reported rather than enforced**: a
   * normal verification stops at the digest stage and never fetches the identity
   * document, which is precisely the state a host running a version nobody has
   * approved yet is in. So this runs the same steps against the same pinned
   * channel, records the same `handshake.peer.*` spans, and carries on past a
   * digest that is not approved so the answer can carry the document too.
   *
   * It is deliberately not a flag on `verifyPeer`. A boolean that turned the
   * digest check into an observation would be one boolean away from admitting a
   * peer whose version nobody approved; a separate method cannot be reached from
   * the handshake at all, and its answer is not an `AttestationVerdict` and
   * cannot be mistaken for one.
   *
   * `cloud` and `cloudBuild` are the trust section's where it names this host as
   * a peer, and the caller's where it does not — a host that is not yet a peer
   * has no entry to read them from, and they are what decides which pinned root
   * the evidence is checked against.
   *
   * The cached verdict and the channel are dropped first: an officer asking what
   * a host is running now is owed this moment's answer and not a verdict reached
   * up to thirty seconds ago.
   */
  async inspect(args: { hostname: string; cloud?: string; cloudBuild?: string }): Promise<InspectedPeer> {
    const { hostname } = args;
    const approvedPeer = this.#trust.peer(hostname);
    const cloud = approvedPeer?.cloud ?? args.cloud;
    const cloudBuild = approvedPeer?.cloudBuild ?? args.cloudBuild;
    if (cloud === undefined || cloudBuild === undefined) {
      return {
        hostname,
        cloud: cloud ?? '',
        cloudBuild: cloudBuild ?? '',
        approved: approvedPeer !== null,
        approvedDigests: [],
        digestApproved: false,
        refusal: errored(
          hostname,
          'pre-check',
          'pack.peer-not-in-pack',
          `${hostname} is not a peer of the trust in force, so an inspection has to be told which cloud and cloud build to check it against`,
        ),
      };
    }

    await this.discard(hostname);
    const approvedDigests = this.#trust.approvedDigests(hostname, cloudBuild);
    const peer: PackPeer = {
      hostname,
      cloud,
      cloudBuild,
      organization: approvedPeer?.organization ?? hostname.split('.')[0] ?? hostname,
      displayName: approvedPeer?.displayName ?? hostname,
    };

    const verdict = await this.#run(peer, { requireHardwareBoundSigner: true, digest: 'observe' });
    const base = {
      hostname,
      cloud,
      cloudBuild,
      approved: approvedPeer !== null,
      approvedDigests,
    } as const;
    if (verdict.outcome !== 'VERIFIED') {
      return { ...base, digestApproved: false, refusal: verdict };
    }

    const digestApproved = approvedDigests.includes(verdict.endpoint.evidenceDigest);
    const identified = await this.#identify(verdict.endpoint);
    if (identified.outcome !== 'VERIFIED') {
      return { ...base, endpoint: verdict.endpoint, digestApproved, refusal: this.#refuse(identified) };
    }
    // Not cached as a verified peer: an inspection is an observation, and a
    // handshake that reused it would be a handshake whose digest check was taken
    // by a path that does not enforce one.
    return {
      ...base,
      endpoint: verdict.endpoint,
      digestApproved,
      identity: identified.peer.identity,
      identityHash: identified.peer.identityHash,
    };
  }

  /** The channel a verified peer is reachable on — the A2A client's transport for the session. */
  channelFor(hostname: string): PinnedChannel | null {
    const channel = this.#channels.get(hostname);
    return channel?.usable ? channel : null;
  }

  /** Drops the channel and every verdict for a peer; the handshake starts over from TLS. */
  async discard(hostname: string): Promise<void> {
    this.#cache.forget(hostname);
    this.#endpoints.forget(hostname);
    const channel = this.#channels.get(hostname);
    this.#channels.delete(hostname);
    await channel?.close();
  }

  async close(): Promise<void> {
    const channels = [...this.#channels.values()];
    this.#channels.clear();
    this.#cache.clear();
    this.#endpoints.clear();
    await Promise.all(channels.map((channel) => channel.close()));
  }

  /**
   * The platform's half: pin the leaf, verify the evidence served on that very channel, check the
   * digest is approved. Everything a model endpoint and a peer have in common, and all a model
   * endpoint has at all.
   */
  async #run(
    peer: PackPeer,
    options: {
      requireHardwareBoundSigner: boolean;
      digest?: 'enforce' | 'observe';
      /**
       * What this pass is allowed to accept, where the caller holds it rather
       * than the trust store's peer index. Only the identity provider passes
       * one: its approved digest is a field of the provider document and not an
       * `approvedDigests` entry, because it is not a peer (ADR-010 §6).
       */
      approvedDigests?: readonly string[];
      /**
       * Where the spans of this pass go. The default is the node's own emitter,
       * which is what a handshake wants; the identity provider passes the null
       * one, because its observation is recorded as `idp.evidence_digest` on the
       * change receipt it authorized and a `handshake.peer.*` span would put the
       * provider on the board as a peer of this organization.
       */
      receipts?: ReceiptEmitter;
    },
  ): Promise<EndpointVerdict> {
    const { hostname } = peer;
    const observeOnly = options.digest === 'observe';
    const receipts = options.receipts ?? this.#receipts;
    const refuse = (refusal: AttestationRefused): AttestationRefused => this.#refuse(refusal, receipts);

    const roots = this.#trust.rootsFor(peer.cloud);
    if (roots.length === 0) {
      return refuse(
        errored(
          hostname,
          'pre-check',
          'pack.no-root-for-cloud',
          `no attestation root is pinned for ${peer.cloud}, so evidence from ${hostname} cannot be trusted`,
        ),
      );
    }
    const approvedDigests = options.approvedDigests
      ? [...options.approvedDigests]
      : this.#trust.approvedDigests(hostname, peer.cloudBuild);
    /* An empty list is two different facts, and they are not the same answer.
       A pack that approves no version of a peer it lists is a misconfigured
       deployment and says so at the pre-check, as it always has (ADR-001 item 5:
       an ERROR is never rendered as a decision). An officer who **revoked** every
       version through the console has taken a decision about this peer, and
       ADR-010 §4.2 fixes what that decision looks like on the wire: BLOCKED at
       `attestation.digest`, no new outcome and no new stage. So a revoked peer
       falls through and is refused where the observed digest can be in the span —
       which is what makes the receipt say which version was turned away. An
       inspection observes rather than enforces and never stops here at all. */
    if (approvedDigests.length === 0 && !observeOnly && !this.#trust.isRevoked(hostname)) {
      return refuse(
        errored(
          hostname,
          'pre-check',
          'pack.no-approved-digests',
          `the pack approves no digest for ${hostname} on cloud build ${peer.cloudBuild}`,
        ),
      );
    }

    const channel = this.#channel(hostname);

    // 1. The evidence bundle, fetched over the channel whose leaf is pinned by this request.
    const fetched = await this.#fetchJson(channel, `${channel.origin}${EVIDENCE_PATH}`, 'tls-pin');
    if ('refusal' in fetched) return refuse(fetched.refusal);

    const tlsFingerprint = channel.fingerprint;
    const tlsLeafPem = channel.leafPem;
    if (!tlsFingerprint || !tlsLeafPem) {
      return refuse(blocked(hostname, 'tls-pin', 'pin.not-established', 'the channel reported no TLS leaf to pin to'));
    }
    receipts.emit({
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
      return refuse(errored(hostname, 'evidence', 'engine.failure', `the verifier threw: ${(error as Error).message}`));
    }

    if (!result.ok) {
      return refuse(blocked(hostname, 'evidence', reasonForVerifyError(result), result.reason));
    }
    if (result.kind !== 'DeploymentEvidence') {
      return refuse(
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
    receipts.emit({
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
      return refuse(
        blocked(
          hostname,
          'digest',
          'digest.malformed',
          `evidence digest ${String(payload.evidenceDigest)} is neither hex nor sha256/<base64url>`,
        ),
      );
    }
    const digestApproved = approvedDigests.includes(observedDigest);
    receipts.emit({
      name: 'handshake.peer.digest',
      attributes: {
        'peer.hostname': hostname,
        'peer.expected_digests': approvedDigests,
        'peer.observed_digest': observedDigest,
        'peer.cloud_build': peer.cloudBuild,
        decision: digestApproved ? 'approved' : 'refused',
      },
    });
    if (!digestApproved && !observeOnly) {
      return refuse(
        blocked(
          hostname,
          'digest',
          'digest.not-approved',
          this.#trust.isRevoked(hostname)
            ? `this organization has revoked every approved version of ${hostname}, which attests to ${observedDigest}`
            : `${hostname} attests to ${observedDigest}, which this organization has not approved for cloud build ${peer.cloudBuild}`,
        ),
      );
    }

    return {
      outcome: 'VERIFIED',
      endpoint: {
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
        verifiedAt: new Date(this.#now()).toISOString(),
      },
    };
  }

  /**
   * The application's half, for a peer only: the identity document served on the same channel,
   * signed by the receipt key it lists, naming the same hostname and the same digest.
   *
   * It is the step that turns a verified endpoint into a peer, and it is deliberately not part of
   * `#run`: a model endpoint has no such document, and a function that skipped the step on a flag
   * would be one flag away from admitting a peer without one.
   */
  async #identify(endpoint: VerifiedEndpoint): Promise<AttestationVerdict> {
    const { hostname } = endpoint;
    const channel = this.#channel(hostname);

    const identityFetch = await this.#fetchJson(channel, `${channel.origin}${IDENTITY_PATH}`, 'identity');
    if ('refusal' in identityFetch) return identityFetch.refusal;

    let parsedIdentity: unknown;
    try {
      parsedIdentity = JSON.parse(identityFetch.body);
    } catch (error) {
      return blocked(
        hostname,
        'identity',
        'identity.malformed',
        `identity document is not JSON: ${(error as Error).message}`,
      );
    }

    const identity = await verifyIdentityDocument({ raw: parsedIdentity });
    if (!identity.ok) {
      return blocked(
        hostname,
        'identity',
        identity.reason === 'malformed' ? 'identity.malformed' : 'identity.signature',
        identity.detail,
      );
    }
    if (identity.document.hostname !== hostname) {
      return blocked(
        hostname,
        'identity',
        'identity.hostname-mismatch',
        `identity document served on ${hostname} names ${identity.document.hostname}`,
      );
    }
    if (hexDigest(identity.document.evidenceDigest) !== endpoint.evidenceDigest) {
      return blocked(
        hostname,
        'identity',
        'identity.digest-mismatch',
        `identity document names digest ${identity.document.evidenceDigest} where the evidence attests to ${endpoint.evidenceDigest}`,
      );
    }

    this.#receipts.emit({
      name: 'handshake.peer.identity',
      attributes: {
        'peer.hostname': hostname,
        'peer.identity_hash': identity.identityHash,
        'peer.identity_key_kid': identity.document.keys.identity.kid,
        'peer.receipt_key_kid': identity.document.keys.receipt.kid,
        /* The fourth attribute of ADR-006 item 3, added by ADR-010 §2.1: the
           organization signing key, observed on the host whose TLS leaf is in
           this peer's evidence. That observation is the whole of `verify` step
           3a — the node cannot attest its own signing key, and a policy set it
           signed is only worth something because somebody else saw the key
           being served by the attested deployment. Absent where the peer
           publishes none, which is every node whose pack names no provider. */
        ...(identity.document.keys.signing === undefined
          ? {}
          : { 'peer.signing_key_kid': identity.document.keys.signing.kid }),
      },
    });

    return {
      outcome: 'VERIFIED',
      peer: { ...endpoint, identity: identity.document, identityHash: identity.identityHash },
    };
  }

  /**
   * A live channel already carries the leaf it was pinned to, so a repeat check inside the cache
   * window needs no network at all. A verdict reached under the model endpoint's waiver must not
   * satisfy a peer check, so what was observed is compared with what is being asked for.
   */
  #cachedPeer(hostname: string, requireHardwareBoundSigner: boolean): VerifiedPeer | null {
    const fingerprint = this.#channel(hostname).fingerprint;
    if (fingerprint === null) return null;
    const cached = this.#cache.find(hostname, fingerprint, this.#now());
    if (cached === null) return null;
    if (requireHardwareBoundSigner && cached.signerBinding.hardwareBound !== true) return null;
    const peer = this.#trust.peer(hostname);
    if (peer === null) return null;
    return this.#trust.approvedDigests(hostname, peer.cloudBuild).includes(cached.evidenceDigest) ? cached : null;
  }

  /** The same, for the model endpoint, which has its own cache because it has no identity. */
  #cachedEndpoint(endpoint: ModelEndpointTrust): VerifiedEndpoint | null {
    const fingerprint = this.#channel(endpoint.hostname).fingerprint;
    if (fingerprint === null) return null;
    const cached = this.#endpoints.find(endpoint.hostname, fingerprint, this.#now());
    if (cached === null) return null;
    return this.#trust.approvedDigests(endpoint.hostname, endpoint.cloudBuild).includes(cached.evidenceDigest)
      ? cached
      : null;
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
            // Carried rather than left in the prose: a host that *answers* and
            // publishes no evidence is a different fact from a host that does not
            // answer, and only a caller with the number can tell them apart
            // (SUP-1422, ADR-010 §6a.1).
            response.status,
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
  #refuse(refusal: AttestationRefused, receipts: ReceiptEmitter = this.#receipts): AttestationRefused {
    receipts.emit({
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

/**
 * The two freshness failures `runFreshnessStage` reports, which both arrive under the `jws` stage.
 *
 * Kept apart on purpose. A bundle older than `maxBundleAge` is the platform not having re-signed
 * yet, which is an answer about the environment and is asked again; a bundle dated in the future
 * beyond the allowed skew is a producer that is wrong, which is an answer about the peer and is
 * final (`ENVIRONMENT_REASONS`, SUP-1281). One regex over both read them as the same refusal.
 */
const BUNDLE_TOO_OLD = /exceeds maxBundleAge/;
const BUNDLE_IN_FUTURE = /in the future/;

function reasonForVerifyError(result: VerifyErr): AttestationReason {
  switch (result.stage) {
    case 'fetch':
      return 'evidence.fetch';
    case 'cert-chain':
      return 'evidence.cert-chain';
    case 'untrusted-root':
      return 'evidence.untrusted-root';
    case 'jws':
      // Freshness failures share the `jws` stage with signature failures upstream; the three
      // read very differently on screen, so they are separated here.
      if (BUNDLE_TOO_OLD.test(result.reason)) return 'evidence.stale';
      if (BUNDLE_IN_FUTURE.test(result.reason)) return 'evidence.issued-in-future';
      return 'evidence.jws';
    case 'tls-fingerprint':
      return 'evidence.tls-fingerprint';
    case 'signer-binding':
      return 'evidence.signer-not-hardware-bound';
    default:
      return 'engine.failure';
  }
}
