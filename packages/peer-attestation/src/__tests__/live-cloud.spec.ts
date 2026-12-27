import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { PeerVerifier } from '../peer-verifier.js';
import { RecordingReceiptEmitter } from '../receipts.js';
import { buildPack } from '../testing/pack.js';
import { TrustStore } from '../trust-pack.js';

/**
 * The same verification pipeline, against a real cloud.
 *
 * Opt-in and skipped by default, because CI has no business depending on a stand being up. Run
 * it against a cloud at the hardware-bound evidence floor (SUP-1262, SUP-1258):
 *
 * ```
 * COHORT_LIVE_EVIDENCE_HOST=cohort-dev-s3.conf-apps.superprotocol.dev \
 * COHORT_LIVE_ROOT_PEM=~/.sp-vm/azure-clusters/cohort-dev/ca.pem \
 * pnpm --filter @cohort-agent/peer-attestation test
 * ```
 *
 * `COHORT_LIVE_EXPECT_IDENTITY=1` when the host is a Cohort Agent node and therefore serves
 * `/.well-known/cohort-agent/identity.json`; without it the run asserts the pipeline reaches
 * the identity stage and blocks there, which is the correct verdict for any other deployment.
 */
const host = process.env.COHORT_LIVE_EVIDENCE_HOST;
const rootPath = process.env.COHORT_LIVE_ROOT_PEM?.replace(/^~/, process.env.HOME ?? '~');
const cloudBuild = process.env.COHORT_LIVE_CLOUD_BUILD ?? 'live';
const expectIdentity = process.env.COHORT_LIVE_EXPECT_IDENTITY === '1';
const live = Boolean(host && rootPath);

const verifiers: PeerVerifier[] = [];
afterAll(async () => {
  await Promise.all(verifiers.splice(0).map((verifier) => verifier.close()));
});

async function verifierFor(
  approvedDigests: string[],
): Promise<{ verifier: PeerVerifier; receipts: RecordingReceiptEmitter }> {
  const pem = readFileSync(rootPath as string, 'utf8');
  // A cloud's `ca.pem` can hold more than one certificate; every one of them is a root this
  // organization pinned for that cloud, and the verifier matches whichever the chain ends in.
  const certificates = pem.split(/(?=-----BEGIN CERTIFICATE-----)/).filter((block) => block.includes('BEGIN'));
  const { pack } = await buildPack({
    organization: 'cohort-dev-check',
    roots: certificates.map((certificate, index) => ({ cloud: 'live', name: `live-root-${index}`, pem: certificate })),
    peers: [{ hostname: host as string, organization: 'live', displayName: 'Live peer', cloud: 'live', cloudBuild }],
    approvedDigests: approvedDigests.map((digest) => ({
      hostname: host as string,
      cloudBuild,
      listingVersion: 'live',
      digest,
    })),
  });
  const receipts = new RecordingReceiptEmitter();
  const verifier = new PeerVerifier({ trust: await TrustStore.load(pack), receipts });
  verifiers.push(verifier);
  return { verifier, receipts };
}

describe.skipIf(!live)('against a live cloud at the hardware-bound floor', () => {
  it('verifies the evidence of a real deployment with the strict signer requirement on', async () => {
    // Nothing is approved yet, so the run stops at the digest and reports what the host
    // actually attests to — which is how an operator learns the digest to approve.
    const probe = await verifierFor([]);
    const discovery = await probe.verifier.verifyPeer(host as string);
    expect(discovery.outcome).toBe('ERROR');

    const observed = await verifierFor(['0'.repeat(64)]);
    const refused = await observed.verifier.verifyPeer(host as string);
    expect(refused).toMatchObject({ outcome: 'BLOCKED', stage: 'digest', reason: 'digest.not-approved' });

    const evidence = observed.receipts.named('handshake.peer.evidence')[0];
    expect(evidence?.attributes['peer.signer_binding']).toMatch(/\/hardware-bound$/);
    expect(observed.receipts.named('handshake.peer.tls')[0]?.attributes['peer.tls_fingerprint']).toMatch(/^sha256\//);

    const digest = String(evidence?.attributes['peer.evidence_digest']);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);

    // Now with that digest approved, the pipeline runs to the end.
    const approved = await verifierFor([digest]);
    const verdict = await approved.verifier.verifyPeer(host as string);

    if (expectIdentity) {
      expect(verdict.outcome).toBe('VERIFIED');
      if (verdict.outcome !== 'VERIFIED') return;
      expect(verdict.peer.signerBinding.hardwareBound).toBe(true);
      expect(verdict.peer.identity.hostname).toBe(host);
    } else {
      // Any deployment that is not a Cohort Agent node serves no identity document, so the
      // verdict is BLOCKED at that stage — with every earlier stage recorded as passed.
      expect(verdict).toMatchObject({ outcome: 'BLOCKED', stage: 'identity', reason: 'identity.fetch' });
      expect(approved.receipts.named('handshake.peer.digest')[0]?.attributes).toMatchObject({
        decision: 'approved',
      });
    }
  }, 60_000);
});
