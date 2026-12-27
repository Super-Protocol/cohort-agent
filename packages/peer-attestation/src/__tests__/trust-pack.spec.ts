import { afterEach, describe, expect, it } from 'vitest';
import { generateNodeKey } from '../keys.js';
import { FakePeer } from '../testing/fake-peer.js';
import { buildPack } from '../testing/pack.js';
import { TrustStore, UnsignedPackError } from '../trust-pack.js';

const open: FakePeer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((peer) => peer.close()));
});

async function rootPem(): Promise<string> {
  const peer = await FakePeer.create();
  open.push(peer);
  return peer.rootPem;
}

const firstDigest = {
  hostname: 'lab-a.example',
  cloudBuild: 'build-523',
  listingVersion: 'v0.1.0',
  digest: 'A'.repeat(64),
};

const peers = [
  { hostname: 'lab-a.example', organization: 'lab-a', displayName: 'Lab A', cloud: 'cloud-1', cloudBuild: 'build-523' },
];
const digests = [
  firstDigest,
  { hostname: 'lab-a.example', cloudBuild: 'build-524', listingVersion: 'v0.1.0', digest: 'b'.repeat(64) },
];

describe('TrustStore', () => {
  it('reads roots, peers and approved digests from a pack the officer signed', async () => {
    const pem = await rootPem();
    const { pack, officer } = await buildPack({
      roots: [{ cloud: 'cloud-1', pem }],
      peers,
      approvedDigests: digests,
      modelEndpoint: { hostname: 'api.router.superprotocol.com', cloud: 'azure-prod', cloudBuild: 'build395' },
    });

    const store = await TrustStore.load(pack, { expectedOfficerKid: officer.kid });
    expect(store.organization).toBe('clinic');
    expect(store.peer('lab-a.example')).toMatchObject({ cloud: 'cloud-1', cloudBuild: 'build-523' });
    expect(store.peer('stranger.example')).toBeNull();
    expect(store.rootsFor('cloud-1')).toHaveLength(1);
    expect(store.rootsFor('cloud-2')).toEqual([]);
    expect(store.modelEndpoint?.hostname).toBe('api.router.superprotocol.com');
  });

  it('keys approved digests by cloud build, because the digest depends on it', async () => {
    const pem = await rootPem();
    const { pack } = await buildPack({ roots: [{ cloud: 'cloud-1', pem }], peers, approvedDigests: digests });
    const store = await TrustStore.load(pack);
    // Lower-cased on the way in: a pack written with upper-case hex must not refuse every peer.
    expect(store.approvedDigests('lab-a.example', 'build-523')).toEqual(['a'.repeat(64)]);
    expect(store.approvedDigests('lab-a.example', 'build-524')).toEqual(['b'.repeat(64)]);
    expect(store.approvedDigests('lab-a.example', 'build-999')).toEqual([]);
  });

  it('refuses a pack whose trust section was edited after it was signed', async () => {
    const pem = await rootPem();
    const { pack } = await buildPack({
      roots: [{ cloud: 'cloud-1', pem }],
      peers,
      approvedDigests: digests,
      tamper: (trust) => ({
        ...trust,
        approvedDigests: [...trust.approvedDigests, { ...firstDigest, digest: 'c'.repeat(64) }],
      }),
    });
    await expect(TrustStore.load(pack)).rejects.toBeInstanceOf(UnsignedPackError);
  });

  it('refuses a pack signed by an officer this deployment was not configured with', async () => {
    const pem = await rootPem();
    const { pack } = await buildPack({ roots: [{ cloud: 'cloud-1', pem }], peers, approvedDigests: digests });
    const other = await generateNodeKey();
    await expect(TrustStore.load(pack, { expectedOfficerKid: other.kid })).rejects.toThrow(/only accepts/);
  });

  it('refuses a root whose recorded fingerprint is not the fingerprint of its PEM', async () => {
    const [pem, otherPem] = await Promise.all([rootPem(), rootPem()]);
    // Signed by the officer over content that already disagrees with itself: the PEM of one
    // root with the fingerprint of another. A signature cannot make that pair true.
    const { pack } = await buildPack({
      roots: [{ cloud: 'cloud-1', pem }],
      peers,
      approvedDigests: digests,
      forge: (trust) => ({
        ...trust,
        roots: trust.roots.map((root) => ({ ...root, pem: otherPem })),
      }),
    });
    await expect(TrustStore.load(pack)).rejects.toThrow(/records fingerprint/);
  });

  it('refuses a root pinned without a verified TEE quote', async () => {
    const pem = await rootPem();
    const { pack } = await buildPack({
      roots: [{ cloud: 'cloud-1', pem, verified: false }],
      peers,
      approvedDigests: digests,
    });
    await expect(TrustStore.load(pack)).rejects.toThrow(/no verified TEE quote/);
  });

  it('refuses a root pinned on an untrusted network type', async () => {
    const pem = await rootPem();
    const { pack } = await buildPack({
      roots: [{ cloud: 'cloud-1', pem, networkType: 'testnet' }],
      peers,
      approvedDigests: digests,
    });
    await expect(TrustStore.load(pack)).rejects.toThrow(/network type "testnet"/);
  });

  it.each([
    ['not an object', 'a pack'],
    ['no signature', { version: '1', officer: { kid: 'k', jwk: {} }, trust: { version: '1' } }],
    ['no officer', { version: '1', trustSignature: 'x', trust: { version: '1' } }],
    ['no trust section', { version: '1', trustSignature: 'x', officer: { kid: 'k', jwk: {} } }],
  ])('refuses a pack that is %s', async (_label, raw) => {
    await expect(TrustStore.load(raw)).rejects.toBeInstanceOf(UnsignedPackError);
  });
});
