import { afterEach, describe, expect, it } from 'vitest';
import { PeerVerifier } from '../peer-verifier.js';
import { RecordingReceiptEmitter } from '../receipts.js';
import { FakePeer, TOKEN_SIGNER } from '../testing/fake-peer.js';
import { buildPack } from '../testing/pack.js';
import { type PackTrust, TrustStore } from '../trust-pack.js';

/**
 * The trust a console applied, and the one entry point that reports a digest
 * instead of enforcing it (ADR-010 §4.4).
 *
 * Three claims, over a real `FakePeer` with real TLS and a real evidence bundle:
 *
 *  1. **A replacement is a whole section, held to the same bar as a load.** The
 *     roots in it are re-checked, an organization it does not belong to is
 *     refused, and the officer kid — the anchor of the chain — is never replaced.
 *  2. **A revoked peer is BLOCKED at the digest stage, not ERRORed at the
 *     pre-check.** An empty approval list means two different things and the
 *     section says which.
 *  3. **An inspection observes and does not admit.** It reports a digest nobody
 *     approved *and* carries on to the identity document, which a verification
 *     never does — and nothing it leaves behind lets a later handshake skip the
 *     digest check.
 */

const CLOUD = 'recording-cloud-1';
const CLOUD_BUILD = 'build-523-release';
const OTHER_DIGEST = 'b'.repeat(64);

const open: { peers: FakePeer[]; verifiers: PeerVerifier[] } = { peers: [], verifiers: [] };

afterEach(async () => {
  await Promise.all(open.verifiers.splice(0).map((verifier) => verifier.close()));
  await Promise.all(open.peers.splice(0).map((peer) => peer.close()));
});

async function harness(options: { peerOptions?: Parameters<typeof FakePeer.create>[0] } = {}) {
  const peer = await FakePeer.create(options.peerOptions ?? {});
  open.peers.push(peer);

  const built = await buildPack({
    roots: [{ cloud: CLOUD, pem: peer.rootPem }],
    peers: [
      { hostname: peer.hostname, organization: 'lab-c', displayName: 'Lab C', cloud: CLOUD, cloudBuild: CLOUD_BUILD },
    ],
    approvedDigests: [
      { hostname: peer.hostname, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.1.0', digest: peer.evidenceDigestHex },
    ],
  });
  const trust = await TrustStore.load(built.pack);
  const receipts = new RecordingReceiptEmitter();
  const verifier = new PeerVerifier({
    trust,
    receipts,
    channelOptions: () => ({ port: peer.port, tlsCa: [peer.tlsRootPem] }),
  });
  open.verifiers.push(verifier);
  return { peer, verifier, receipts, trust };
}

/** The section in force with every approval of one host withdrawn, as an apply writes it. */
function revoking(trust: TrustStore, hostname: string): PackTrust {
  return {
    ...trust.trust,
    approvedDigests: trust.trust.approvedDigests.filter((entry) => entry.hostname !== hostname),
    revoked: [hostname],
  };
}

describe('replacing the trust in force', () => {
  it('puts the applied section in force for every lookup, and keeps the officer as the anchor', async () => {
    const { peer, trust } = await harness();
    const officerKid = trust.officerKid;

    await trust.replace({
      ...trust.trust,
      approvedDigests: [
        ...trust.trust.approvedDigests,
        { hostname: peer.hostname, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.2.0', digest: OTHER_DIGEST },
      ],
    });

    expect(trust.approvedDigests(peer.hostname, CLOUD_BUILD)).toEqual([peer.evidenceDigestHex, OTHER_DIGEST]);
    expect(trust.approvals).toHaveLength(2);
    // The anchor of the chain, not a field of the document that moved.
    expect(trust.officerKid).toBe(officerKid);
  });

  it('refuses a section for another organization, and keeps the one in force', async () => {
    const { peer, trust } = await harness();

    await expect(trust.replace({ ...trust.trust, organization: 'pharma' })).rejects.toThrow(/pharma/);
    expect(trust.approvedDigests(peer.hostname, CLOUD_BUILD)).toEqual([peer.evidenceDigestHex]);
  });

  it('holds a replacement to the root checks a load runs', async () => {
    const { trust } = await harness();
    const root = trust.trust.roots[0];
    if (root === undefined) throw new Error('the harness pins one root');

    await expect(
      trust.replace({ ...trust.trust, roots: [{ ...root, fingerprint: `sha256/${'z'.repeat(43)}` }] }),
    ).rejects.toThrow(/records fingerprint/);
  });

  it('answers every peer of the section in force, in its own order', async () => {
    const { peer, trust } = await harness();
    const added = {
      hostname: 'lab-d.conf-apps.superprotocol.dev',
      organization: 'lab-d',
      displayName: 'Lab D',
      cloud: CLOUD,
      cloudBuild: CLOUD_BUILD,
    };

    await trust.replace({ ...trust.trust, peers: [...trust.trust.peers, added] });

    expect(trust.peers.map((entry) => entry.hostname)).toEqual([peer.hostname, added.hostname]);
    expect(trust.peer(added.hostname)).toMatchObject({ organization: 'lab-d' });
  });
});

describe('a peer whose every approved version was revoked', () => {
  it('is BLOCKED at the digest stage with the version it is running, not ERRORed at the pre-check', async () => {
    const { peer, verifier, trust, receipts } = await harness();
    await trust.replace(revoking(trust, peer.hostname));
    expect(trust.isRevoked(peer.hostname)).toBe(true);

    const verdict = await verifier.verifyPeer(peer.hostname);

    expect(verdict.outcome).toBe('BLOCKED');
    if (verdict.outcome === 'VERIFIED') return;
    expect(verdict.stage).toBe('digest');
    expect(verdict.reason).toBe('digest.not-approved');
    expect(verdict.detail).toContain('revoked');
    // The span a reader of the rail sees: which version was turned away, and
    // that nothing at all was approved for it.
    const digest = receipts.named('handshake.peer.digest').at(-1);
    expect(digest?.attributes['peer.observed_digest']).toBe(peer.evidenceDigestHex);
    expect(digest?.attributes['peer.expected_digests']).toEqual([]);
    expect(digest?.attributes.decision).toBe('refused');
  });

  it('is an ERROR at the pre-check when the pack simply approves nothing, which is a different fact', async () => {
    const { peer, verifier, trust } = await harness();
    // No `revoked` beside it: this is a pack nobody filled in, not a decision.
    await trust.replace({
      ...trust.trust,
      approvedDigests: trust.trust.approvedDigests.filter((entry) => entry.hostname !== peer.hostname),
    });

    const verdict = await verifier.verifyPeer(peer.hostname);

    expect(verdict.outcome).toBe('ERROR');
    if (verdict.outcome === 'VERIFIED') return;
    expect(verdict.stage).toBe('pre-check');
    expect(verdict.reason).toBe('pack.no-approved-digests');
  });

  it('is admitted again once the version is approved back', async () => {
    const { peer, verifier, trust } = await harness();
    await trust.replace(revoking(trust, peer.hostname));
    expect((await verifier.verifyPeer(peer.hostname)).outcome).toBe('BLOCKED');

    await trust.replace({
      ...trust.trust,
      revoked: [],
      approvedDigests: [
        {
          hostname: peer.hostname,
          cloudBuild: CLOUD_BUILD,
          listingVersion: 'v0.2.0',
          digest: peer.evidenceDigestHex,
        },
      ],
    });
    // The cached refusal is not a cache: a verdict is only cached when it
    // verified, so the next ask re-runs every stage against the section in force.
    expect((await verifier.verifyPeer(peer.hostname)).outcome).toBe('VERIFIED');
  });
});

describe('inspecting a host, with nothing applied', () => {
  it('reports a version nobody approved and still fetches the identity document', async () => {
    const { peer, verifier, trust } = await harness();
    await trust.replace({
      ...trust.trust,
      approvedDigests: [
        { hostname: peer.hostname, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.1.0', digest: OTHER_DIGEST },
      ],
    });

    const inspected = await verifier.inspect({ hostname: peer.hostname });

    expect(inspected.approved).toBe(true);
    expect(inspected.digestApproved).toBe(false);
    expect(inspected.approvedDigests).toEqual([OTHER_DIGEST]);
    // The two things a verification would never have reached: the endpoint and
    // the document, past a digest the organization has not approved.
    expect(inspected.endpoint?.evidenceDigest).toBe(peer.evidenceDigestHex);
    expect(inspected.endpoint?.signerBinding.hardwareBound).toBe(true);
    expect(inspected.identity?.keys.identity.kid).toBe(peer.keys.identity.kid);
    expect(inspected.refusal).toBeUndefined();
  });

  it('leaves no verdict a later handshake could be admitted on', async () => {
    const { peer, verifier, trust } = await harness();
    await trust.replace({
      ...trust.trust,
      approvedDigests: [
        { hostname: peer.hostname, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.1.0', digest: OTHER_DIGEST },
      ],
    });

    await verifier.inspect({ hostname: peer.hostname });
    const verdict = await verifier.verifyPeer(peer.hostname);

    expect(verdict.outcome).toBe('BLOCKED');
    if (verdict.outcome === 'VERIFIED') return;
    expect(verdict.stage).toBe('digest');
  });

  it('stops at a signer that is not bound to measured hardware, and names that as the reason', async () => {
    const { peer, verifier } = await harness({ peerOptions: { signerChallenge: TOKEN_SIGNER } });

    const inspected = await verifier.inspect({ hostname: peer.hostname });

    /* No endpoint, because the verification stops there: the hardware-bound
       requirement is inside the platform verifier and is not a step this path can
       run past. What the caller gets is the stable reason, which is what decides
       **which** of the four checks a reader sees coloured — `chain`, not
       `evidence`, because "a genuine confidential cloud" is what the binding is
       about (`checkOf` in `apps/node/src/trust/peers-apply.service.ts`). */
    expect(inspected.endpoint).toBeUndefined();
    expect(inspected.refusal?.reason).toBe('evidence.signer-not-hardware-bound');
    expect(inspected.digestApproved).toBe(false);
  });

  it('refuses a host that is no peer and names no cloud, rather than guessing one', async () => {
    const { verifier } = await harness();

    const inspected = await verifier.inspect({ hostname: 'lab-d.conf-apps.superprotocol.dev' });

    expect(inspected.approved).toBe(false);
    expect(inspected.refusal?.reason).toBe('pack.peer-not-in-pack');
    expect(inspected.endpoint).toBeUndefined();
  });

  it('checks a host that is not yet a peer against the cloud the officer names', async () => {
    const { peer, verifier, trust } = await harness();
    // The same host, with its entry taken out: this is the state an officer is in
    // before they add a new organization — the root for its cloud is pinned and
    // nothing else about it is.
    await trust.replace({ ...trust.trust, peers: [], approvedDigests: [] });

    const inspected = await verifier.inspect({ hostname: peer.hostname, cloud: CLOUD, cloudBuild: CLOUD_BUILD });

    expect(inspected.approved).toBe(false);
    expect(inspected.digestApproved).toBe(false);
    expect(inspected.endpoint?.evidenceDigest).toBe(peer.evidenceDigestHex);
    expect(inspected.identity?.hostname).toBe(peer.hostname);
  });

  it('says which cloud has no pinned root, so the answer is to import one first', async () => {
    const { verifier } = await harness();

    const inspected = await verifier.inspect({
      hostname: 'lab-d.conf-apps.superprotocol.dev',
      cloud: 'another-cloud',
      cloudBuild: 'api-1',
    });

    expect(inspected.refusal?.reason).toBe('pack.no-root-for-cloud');
  });

  it('checks an approved peer against the cloud its own entry names, never the one the body asks for', async () => {
    const { peer, verifier } = await harness();

    // The entry is the officer's decision; a body that named another cloud would
    // be a caller choosing which root the evidence is checked against.
    const inspected = await verifier.inspect({ hostname: peer.hostname, cloud: 'another-cloud', cloudBuild: 'api-1' });

    expect(inspected.cloud).toBe(CLOUD);
    expect(inspected.cloudBuild).toBe(CLOUD_BUILD);
    expect(inspected.digestApproved).toBe(true);
  });
});

describe('a store over an applied generation, for a reader that is not the deployment', () => {
  it('takes the section and the anchor it was checked back to, and holds the roots to the same bar', async () => {
    const { peer, trust } = await harness();

    const store = await TrustStore.applied(trust.trust, trust.officerKid);

    expect(store.organization).toBe(trust.organization);
    expect(store.officerKid).toBe(trust.officerKid);
    expect(store.approvedDigests(peer.hostname, CLOUD_BUILD)).toEqual([peer.evidenceDigestHex]);

    const root = trust.trust.roots[0];
    if (root === undefined) throw new Error('the harness pins one root');
    await expect(
      TrustStore.applied(
        { ...trust.trust, roots: [{ ...root, fingerprint: `sha256/${'z'.repeat(43)}` }] },
        'officer-1',
      ),
    ).rejects.toThrow(/records fingerprint/);
  });
});
