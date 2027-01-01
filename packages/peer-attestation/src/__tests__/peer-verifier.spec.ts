import { afterEach, describe, expect, it } from 'vitest';
import { PeerVerifier } from '../peer-verifier.js';
import { RecordingReceiptEmitter } from '../receipts.js';
import { FakePeer, TOKEN_SIGNER } from '../testing/fake-peer.js';
import { buildPack } from '../testing/pack.js';
import { TrustStore } from '../trust-pack.js';

const CLOUD = 'recording-cloud-1';
const CLOUD_BUILD = 'build-523-release';

const open: { peers: FakePeer[]; verifiers: PeerVerifier[] } = { peers: [], verifiers: [] };

afterEach(async () => {
  await Promise.all(open.verifiers.splice(0).map((verifier) => verifier.close()));
  await Promise.all(open.peers.splice(0).map((peer) => peer.close()));
});

interface HarnessOptions {
  peerOptions?: Parameters<typeof FakePeer.create>[0];
  /** What the pack approves. Defaults to what the peer actually attests to. */
  approvedDigest?: string;
  /** Leave the peer out of the pack, or out of its cloud's roots. */
  omit?: 'peer' | 'root' | 'digest';
  now?: () => number;
  /** Also declare this peer as the organization's model endpoint. */
  asModelEndpoint?: boolean;
  /**
   * Also pin this peer's host as the organization's identity provider
   * (ADR-010 §6).
   *
   * `digest` is what the signed document approves for it — the peer's own by
   * default, and a number nobody is serving where the case is a replaced
   * provider. `cloud` is overridable so a pack that pins no root for the
   * provider's cloud can be built.
   */
  asIdentityProvider?: { digest?: string; cloud?: string };
}

async function harness(options: HarnessOptions = {}) {
  const peer = await FakePeer.create(options.peerOptions ?? {});
  open.peers.push(peer);

  const built = await buildPack({
    roots: options.omit === 'root' ? [] : [{ cloud: CLOUD, pem: peer.rootPem }],
    peers:
      options.omit === 'peer'
        ? []
        : [
            {
              hostname: peer.hostname,
              organization: 'lab-a',
              displayName: 'Lab A',
              cloud: CLOUD,
              cloudBuild: CLOUD_BUILD,
            },
          ],
    approvedDigests:
      options.omit === 'digest'
        ? []
        : [
            {
              hostname: peer.hostname,
              cloudBuild: CLOUD_BUILD,
              listingVersion: 'v0.1.0',
              digest: options.approvedDigest ?? peer.evidenceDigestHex,
            },
          ],
    ...(options.asModelEndpoint
      ? { modelEndpoint: { hostname: peer.hostname, cloud: CLOUD, cloudBuild: CLOUD_BUILD } }
      : {}),
    ...(options.asIdentityProvider === undefined
      ? {}
      : {
          identityProvider: {
            evidence: {
              hostname: peer.hostname,
              cloud: options.asIdentityProvider.cloud ?? CLOUD,
              cloudBuild: CLOUD_BUILD,
              digest: options.asIdentityProvider.digest ?? peer.evidenceDigestHex,
            },
          },
        }),
  });
  const trust = await TrustStore.load(built.pack);
  const receipts = new RecordingReceiptEmitter();
  const verifier = new PeerVerifier({
    trust,
    receipts,
    ...(options.now ? { now: options.now } : {}),
    channelOptions: () => ({ port: peer.port, tlsCa: [peer.tlsRootPem] }),
  });
  open.verifiers.push(verifier);
  return { peer, verifier, receipts, trust };
}

describe('PeerVerifier — a peer that passes every stage', () => {
  it('verifies the peer and reports what it observed', async () => {
    const { peer, verifier } = await harness();
    const verdict = await verifier.verifyPeer(peer.hostname);

    expect(verdict.outcome).toBe('VERIFIED');
    if (verdict.outcome !== 'VERIFIED') return;
    expect(verdict.peer).toMatchObject({
      hostname: peer.hostname,
      evidenceDigest: peer.evidenceDigestHex,
      cloud: CLOUD,
      cloudBuild: CLOUD_BUILD,
      tlsFingerprint: peer.bundle.certFingerprint,
    });
    expect(verdict.peer.signerBinding.hardwareBound).toBe(true);
    expect(verdict.peer.identity.keys.identity.kid).toBe(peer.keys.identity.kid);
    expect(verdict.peer.tlsLeafPem).toContain('BEGIN CERTIFICATE');
    expect(verifier.channelFor(peer.hostname)?.fingerprint).toBe(verdict.peer.tlsFingerprint);
  });

  it('emits a receipt span for every stage, with the attributes ADR-006 names', async () => {
    const { peer, verifier, receipts } = await harness();
    await verifier.verifyPeer(peer.hostname);

    expect(receipts.spans.map((span) => span.name)).toEqual([
      'handshake.peer.tls',
      'handshake.peer.evidence',
      'handshake.peer.digest',
      'handshake.peer.identity',
    ]);
    expect(receipts.named('handshake.peer.evidence')[0]?.attributes).toMatchObject({
      'peer.evidence_digest': peer.evidenceDigestHex,
      'peer.signer_binding': 'quote/tdx/hardware-bound',
    });
    expect(receipts.named('handshake.peer.digest')[0]?.attributes).toMatchObject({ decision: 'approved' });
    expect(receipts.named('handshake.peer.identity')[0]?.attributes).toMatchObject({
      'peer.receipt_key_kid': peer.keys.receipt.kid,
    });
  });

  it('answers from the verdict cache inside the window, without reaching the peer again', async () => {
    let now = Date.now();
    const { peer, verifier } = await harness({ now: () => now });
    expect((await verifier.verifyPeer(peer.hostname)).outcome).toBe('VERIFIED');

    await peer.close();
    now += 29_000;
    expect((await verifier.verifyPeer(peer.hostname)).outcome).toBe('VERIFIED');

    now += 2_000;
    const afterWindow = await verifier.verifyPeer(peer.hostname);
    expect(afterWindow.outcome).toBe('BLOCKED');
  });
});

describe('PeerVerifier — a peer that fails a stage is BLOCKED', () => {
  it('refuses evidence older than the freshness window', async () => {
    const { peer, verifier } = await harness({
      peerOptions: { issuedAt: new Date(Date.now() - 10 * 60_000) },
    });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'evidence',
      reason: 'evidence.stale',
    });
  });

  /**
   * The other half of the freshness check, under a code of its own.
   *
   * Both arrive from the platform verifier at the `jws` stage and one regex over the two used to
   * collapse them into `evidence.stale`. They are opposite answers: a bundle the platform has not
   * re-signed yet is cured by asking again a few seconds later, and a bundle dated ahead of this
   * verifier's clock is a producer that is wrong and only gets further ahead (SUP-1281).
   */
  it('refuses evidence dated in the future under a code of its own', async () => {
    const { peer, verifier } = await harness({
      // The platform verifier tolerates 60 s of benign clock skew, so this is well past it.
      peerOptions: { issuedAt: new Date(Date.now() + 15 * 60_000) },
    });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'evidence',
      reason: 'evidence.issued-in-future',
    });
  });

  it('refuses a digest the privacy officer has not approved', async () => {
    const { peer, verifier, receipts } = await harness({ approvedDigest: 'b'.repeat(64) });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'digest',
      reason: 'digest.not-approved',
    });
    expect(receipts.named('handshake.peer.digest')[0]?.attributes).toMatchObject({ decision: 'refused' });
    expect(receipts.named('handshake.peer.identity')).toHaveLength(0);
  });

  it('refuses a chain that does not terminate in a root this organization pinned', async () => {
    const stranger = await FakePeer.create();
    open.peers.push(stranger);
    const built = await buildPack({
      roots: [{ cloud: CLOUD, pem: stranger.rootPem }],
      peers: [],
      approvedDigests: [],
    });
    const peer = await FakePeer.create();
    open.peers.push(peer);
    const trust = await TrustStore.load(
      (
        await buildPack({
          roots: [{ cloud: CLOUD, pem: stranger.rootPem }],
          peers: [
            {
              hostname: peer.hostname,
              organization: 'lab-a',
              displayName: 'Lab A',
              cloud: CLOUD,
              cloudBuild: CLOUD_BUILD,
            },
          ],
          approvedDigests: [
            {
              hostname: peer.hostname,
              cloudBuild: CLOUD_BUILD,
              listingVersion: 'v0.1.0',
              digest: peer.evidenceDigestHex,
            },
          ],
          officer: built.officer,
        })
      ).pack,
    );
    const verifier = new PeerVerifier({
      trust,
      channelOptions: () => ({ port: peer.port, tlsCa: [peer.tlsRootPem] }),
    });
    open.verifiers.push(verifier);

    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'evidence',
      reason: 'evidence.untrusted-root',
    });
  });

  it('refuses a signer that is not bound to measured hardware', async () => {
    const { peer, verifier } = await harness({ peerOptions: { signerChallenge: TOKEN_SIGNER } });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'evidence',
      reason: 'evidence.signer-not-hardware-bound',
    });
  });

  it('refuses a peer that serves no identity document', async () => {
    const { peer, verifier } = await harness({ peerOptions: { identityOverride: () => null } });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'identity',
      reason: 'identity.fetch',
    });
  });

  it('refuses an identity document that names another hostname', async () => {
    const { peer, verifier } = await harness({
      peerOptions: { identityOverride: (document) => ({ ...document, hostname: 'lab-b.example' }) },
    });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'identity',
      reason: 'identity.signature',
    });
  });

  it('refuses an identity document whose digest is not the one the evidence attests to', async () => {
    const { peer, verifier } = await harness({
      peerOptions: {
        identityOverride: (document) => ({ ...document, evidenceDigest: 'f'.repeat(64) }),
      },
    });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'identity',
      reason: 'identity.signature',
    });
  });

  it('records the refusal as a receipt', async () => {
    const { peer, verifier, receipts } = await harness({ approvedDigest: 'b'.repeat(64) });
    await verifier.verifyPeer(peer.hostname);
    expect(receipts.named('handshake.outcome')[0]?.attributes).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'digest',
      reason: 'digest.not-approved',
    });
  });
});

describe('PeerVerifier — what the node cannot check is an ERROR, never a decision', () => {
  it('refuses to verify a host the pack does not name as a peer', async () => {
    const { peer, verifier } = await harness({ omit: 'peer' });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.peer-not-in-pack',
    });
  });

  it('refuses to verify a peer whose cloud has no pinned root', async () => {
    const { peer, verifier } = await harness({ omit: 'root' });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.no-root-for-cloud',
    });
  });

  it('refuses to verify a peer with no approved digest for its cloud build', async () => {
    const { peer, verifier } = await harness({ omit: 'digest' });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.no-approved-digests',
    });
  });
});

describe('PeerVerifier — a leaf that changes mid-session', () => {
  it('blocks the peer, discards the channel and re-pins on the next handshake', async () => {
    const { peer, verifier } = await harness();
    const first = await verifier.verifyPeer(peer.hostname);
    expect(first.outcome).toBe('VERIFIED');

    await peer.rotateLeaf();
    await verifier.discard(peer.hostname);

    const afterRotation = await verifier.verifyPeer(peer.hostname);
    expect(afterRotation).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'evidence',
      reason: 'evidence.tls-fingerprint',
    });

    // Once the producer republishes for the renewed certificate — within 60 s on the platform —
    // the handshake succeeds again, against the new leaf.
    await peer.republishForCurrentLeaf();
    await verifier.discard(peer.hostname);
    const republished = await verifier.verifyPeer(peer.hostname);
    expect(republished.outcome).toBe('VERIFIED');
    if (republished.outcome !== 'VERIFIED') return;
    expect(republished.peer.tlsFingerprint).not.toBe(first.outcome === 'VERIFIED' ? first.peer.tlsFingerprint : null);
  });

  it('blocks when the leaf changes under a live channel', async () => {
    let now = Date.now();
    const { peer, verifier } = await harness({ now: () => now });
    expect((await verifier.verifyPeer(peer.hostname)).outcome).toBe('VERIFIED');

    await peer.rotateLeaf();
    // Past the verdict window, so the next pass really goes to the peer.
    now += 31_000;

    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'tls-pin',
      reason: 'pin.leaf-changed',
    });
  });
});

describe('PeerVerifier — the Confidential Router is not a peer', () => {
  it('verifies the model endpoint with the hardware-bound requirement waived, and records what it saw', async () => {
    const { peer, verifier, receipts } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER },
      asModelEndpoint: true,
    });

    const verdict = await verifier.verifyModelEndpoint();
    expect(verdict.outcome).toBe('VERIFIED');
    if (verdict.outcome !== 'VERIFIED') return;
    expect(verdict.endpoint.signerBinding.hardwareBound).toBe(false);
    expect(receipts.named('handshake.peer.evidence')[0]?.attributes['peer.signer_binding']).toBe(
      'secret/token/not-hardware-bound',
    );

    // The waiver belongs to that one endpoint: the same host, asked for as a peer, is blocked.
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      reason: 'evidence.signer-not-hardware-bound',
    });
  });

  /**
   * `identity.json` is this application's document, not the platform's, and the
   * Router does not run this application. A model endpoint therefore verifies to
   * a `VerifiedEndpoint` — the platform's evidence and nothing more — and the
   * absence of that document is not a refusal (architecture 5.3, SUP-1248).
   */
  it('verifies an endpoint that serves no identity document', async () => {
    const { verifier } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER, identityOverride: () => null },
      asModelEndpoint: true,
    });

    const verdict = await verifier.verifyModelEndpoint();
    expect(verdict.outcome).toBe('VERIFIED');
  });

  /** A Cohort Agent peer that serves no identity document is still refused. */
  it('still refuses a peer that serves no identity document', async () => {
    const { peer, verifier } = await harness({ peerOptions: { identityOverride: () => null } });
    expect(await verifier.verifyPeer(peer.hostname)).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'identity',
    });
  });

  it('errors when the pack declares no model endpoint', async () => {
    const { verifier } = await harness();
    expect(await verifier.verifyModelEndpoint()).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.peer-not-in-pack',
    });
  });
});

/**
 * The organization's identity provider, checked the way a peer is (ADR-010 §6,
 * SUP-1422).
 *
 * The screen has said since 0.2.0 that "a replaced one is refused the way a
 * replaced peer is" and nothing checked it: the pinned digest was read and
 * stamped onto every change receipt, and a Keycloak replaced by one serving the
 * same issuer was accepted. These are the cases that sentence now rests on, run
 * against the same `FakePeer` a peer is run against — the same TLS leaf, the same
 * pinned root, the same evidence document.
 */
describe('PeerVerifier — the identity provider is a deployment, not a URL', () => {
  it('verifies the provider against the pinned root and the approved digest, signer waived', async () => {
    // The provider on the recording clouds is the `organization-identity`
    // listing, whose evidence signer is at the platform's floor (ADR-010 Q16).
    const { peer, verifier } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER },
      asIdentityProvider: {},
    });

    const verdict = await verifier.verifyIdentityProvider();
    expect(verdict.outcome).toBe('VERIFIED');
    if (verdict.outcome !== 'VERIFIED') return;
    expect(verdict.endpoint.hostname).toBe(peer.hostname);
    // The observed digest, which is what a change receipt then carries.
    expect(verdict.endpoint.evidenceDigest).toBe(peer.evidenceDigestHex);
    expect(verdict.endpoint.tlsFingerprint).toBe(peer.bundle.certFingerprint);
    expect(verdict.endpoint.signerBinding.hardwareBound).toBe(false);
  });

  /**
   * The case the product claim is about: a Keycloak replaced by one that serves
   * the same issuer and a key set the node can read, whose own deployment is a
   * version nobody approved.
   */
  it('refuses a provider whose deployment attests to a digest this organization did not approve', async () => {
    const { verifier } = await harness({ asIdentityProvider: { digest: 'b'.repeat(64) } });

    expect(await verifier.verifyIdentityProvider()).toMatchObject({
      outcome: 'BLOCKED',
      stage: 'digest',
      reason: 'digest.not-approved',
    });
  });

  /**
   * A host that answers and publishes no Deployment Evidence, which is what a
   * Keycloak replaced by a deployment that is not on the platform at all looks
   * like. The **status** travels on the refusal, because `evidence.fetch` is the
   * same reason code as a connection that would not open and the two are not the
   * same fact about the host — the node's own classification reads this number
   * and never the prose beside it (SUP-1422, CTO review of PR #128).
   */
  it('refuses a provider that serves no evidence at all, and carries the status it answered with', async () => {
    const { peer, verifier } = await harness({ asIdentityProvider: {} });
    peer.stopServingEvidence();

    expect(await verifier.verifyIdentityProvider()).toMatchObject({
      outcome: 'BLOCKED',
      reason: 'evidence.fetch',
      status: 404,
    });
  });

  /**
   * A pin on a cloud this organization has no root for is not a decision about
   * the provider: it is this organization's own documents disagreeing, and
   * ADR-001 item 5 keeps that an ERROR rather than rendering it as a verdict.
   */
  it('errors where the pack pins no root for the provider’s cloud', async () => {
    const { verifier } = await harness({ asIdentityProvider: { cloud: 'a-cloud-nobody-pinned' } });

    expect(await verifier.verifyIdentityProvider()).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.no-root-for-cloud',
    });
  });

  it('errors where the organization pins no evidence for its provider', async () => {
    const { verifier } = await harness();
    expect(await verifier.verifyIdentityProvider()).toMatchObject({
      outcome: 'ERROR',
      stage: 'pre-check',
      reason: 'pack.peer-not-in-pack',
    });
  });

  /**
   * The provider is not a peer of this organization and must not arrive on the
   * board as one. `PeerObservations` builds its peer cards out of
   * `handshake.peer.*` spans, so a pass that emitted them would put the
   * organization's own Keycloak in the list of parties it exchanges records
   * with. The observation is recorded where it belongs: `idp.evidence_digest` on
   * the receipt of the change the provider authorized.
   */
  it('records no handshake span: the provider is not a peer of this organization', async () => {
    const { verifier, receipts } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER },
      asIdentityProvider: {},
    });

    expect((await verifier.verifyIdentityProvider()).outcome).toBe('VERIFIED');
    expect(receipts.spans).toEqual([]);

    // And a refusal is just as silent, which is the other half of the same rule.
    const refused = await harness({ asIdentityProvider: { digest: 'c'.repeat(64) } });
    expect((await refused.verifier.verifyIdentityProvider()).outcome).toBe('BLOCKED');
    expect(refused.receipts.spans).toEqual([]);
  });

  /**
   * A peer is answered from the verdict cache inside its window; the provider is
   * not. The caller asks this question at the moment it is about to read the
   * provider's keys, and an answer reached thirty seconds ago would be an answer
   * about a deployment that has had thirty seconds to be replaced.
   */
  it('asks the provider again every time, rather than answering from a cached verdict', async () => {
    const { peer, verifier } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER },
      asIdentityProvider: {},
    });

    expect((await verifier.verifyIdentityProvider()).outcome).toBe('VERIFIED');
    const afterFirst = peer.evidenceFetches;
    expect((await verifier.verifyIdentityProvider()).outcome).toBe('VERIFIED');
    expect(peer.evidenceFetches).toBeGreaterThan(afterFirst);
  });

  /**
   * The pin in force is the caller's, because the provider is a field of the
   * signed settings document and an officer may move it (§5.4). The pack's is
   * generation 0 and stays the default — the same split `verifyModelEndpoint`
   * keeps for the endpoint.
   */
  it('checks the provider the caller names over the one the pack pinned', async () => {
    const { peer, verifier } = await harness({
      peerOptions: { signerChallenge: TOKEN_SIGNER },
      asIdentityProvider: { digest: 'd'.repeat(64) },
    });

    // The pack's pin is a digest nobody serves; the applied one is what is running.
    expect((await verifier.verifyIdentityProvider()).outcome).toBe('BLOCKED');
    expect(
      (
        await verifier.verifyIdentityProvider({
          hostname: peer.hostname,
          cloud: CLOUD,
          cloudBuild: CLOUD_BUILD,
          digest: peer.evidenceDigestHex,
        })
      ).outcome,
    ).toBe('VERIFIED');
  });
});
