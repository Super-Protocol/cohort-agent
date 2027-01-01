import { describe, expect, it } from 'vitest';
import {
  buildIdentityDocument,
  identityHashOf,
  publishedKeys,
  type RetiredPublicKey,
  svidOf,
  verifyIdentityDocument,
} from '../identity.js';
import { generateNodeKey, generateNodeKeys } from '../keys.js';
import type { IdentityDocument } from '../types.js';

async function document(): Promise<IdentityDocument> {
  const keys = await generateNodeKeys();
  return buildIdentityDocument({
    hostname: 'clinic.conf-apps.superprotocol.dev',
    evidenceDigest: 'a'.repeat(64),
    spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
    instance: 'i-01',
    keys,
  });
}

describe('identity document', () => {
  it('is signed by the receipt key it lists', async () => {
    const identity = await document();
    const checked = await verifyIdentityDocument({ raw: JSON.parse(JSON.stringify(identity)) });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.document.keys.identity.kid).not.toBe(checked.document.keys.receipt.kid);
    expect(checked.identityHash).toBe(await identityHashOf(identity));
    // The workload identity of ADR-005 item 1 is the pair: the stable id the
    // Cedar principal is, plus the instance a passport's `iss` and `sub` carry.
    expect(svidOf(checked.document)).toBe(
      'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212/i-01',
    );
  });

  it('refuses a body that was edited after it was signed', async () => {
    const identity = await document();
    const tampered = { ...identity, evidenceDigest: 'b'.repeat(64) };
    const checked = await verifyIdentityDocument({ raw: tampered });
    expect(checked).toMatchObject({ ok: false, reason: 'signature' });
  });

  it('refuses a document signed by a key other than the receipt key it publishes', async () => {
    const [mine, theirs] = await Promise.all([generateNodeKeys(), generateNodeKeys()]);
    const identity = await buildIdentityDocument({
      hostname: 'lab-a.example',
      evidenceDigest: 'c'.repeat(64),
      spiffeId: 'spiffe://lab-a.example/cohort-agent/node/45ef61b52212',
      instance: 'i-01',
      keys: { identity: mine.identity, receipt: theirs.receipt },
    });
    // Publish my own receipt key while the signature was made with another one.
    const swapped: IdentityDocument = {
      ...identity,
      keys: { ...identity.keys, receipt: { kid: mine.receipt.kid, jwk: mine.receipt.publicJwk } },
    };
    const checked = await verifyIdentityDocument({ raw: swapped });
    expect(checked).toMatchObject({ ok: false, reason: 'signature' });
  });

  it('refuses a key id that is not the thumbprint of the key it labels', async () => {
    const identity = await document();
    const relabelled: IdentityDocument = {
      ...identity,
      keys: { ...identity.keys, identity: { ...identity.keys.identity, kid: 'not-a-thumbprint' } },
    };
    const checked = await verifyIdentityDocument({ raw: relabelled });
    expect(checked).toMatchObject({ ok: false, reason: 'signature' });
  });

  it.each([
    ['not an object', 42],
    ['an unknown version', { version: '2' }],
    [
      'no hostname',
      { version: '1', evidenceDigest: 'x', spiffeId: 's', instance: 'i-01', issuedAt: 'i', signature: 'j' },
    ],
    [
      'no instance, which an SVID cannot be derived without',
      { version: '1', hostname: 'h', evidenceDigest: 'x', spiffeId: 's', issuedAt: 'i', signature: 'j' },
    ],
    [
      'no receipt key',
      {
        version: '1',
        hostname: 'h',
        evidenceDigest: 'x',
        spiffeId: 's',
        instance: 'i-01',
        issuedAt: 'i',
        signature: 'j',
        keys: { identity: { kid: 'k', jwk: {} } },
      },
    ],
  ])('refuses a document with %s', async (_label, raw) => {
    expect(await verifyIdentityDocument({ raw })).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

/**
 * The per-process keys of earlier lifetimes, published beside the ones in force
 * (SUP-1430, ADR-006 decision 3).
 *
 * A persistent session store outlives the process that opened it, and the
 * identity and receipt keys do not: every key an earlier Pod signed with is
 * published here or the receipts it wrote are unverifiable. What these check is
 * the one property that makes the lists safe to resolve a signature across —
 * every entry is held to the thumbprint of the key it labels and to naming the
 * lifetime it belonged to, exactly as a key in force is.
 */
describe('the retired per-process keys of earlier lifetimes', () => {
  const retiredFrom = async (instance: string): Promise<RetiredPublicKey> => {
    const key = await generateNodeKey();
    return { kid: key.kid, publicJwk: key.publicJwk, instance, retiredAt: '2026-12-24T09:00:00.000Z' };
  };

  const withHistory = async (
    overrides: { retiredIdentity?: readonly RetiredPublicKey[]; retiredReceipt?: readonly RetiredPublicKey[] } = {},
  ): Promise<IdentityDocument> => {
    const keys = await generateNodeKeys();
    return buildIdentityDocument({
      hostname: 'clinic.conf-apps.superprotocol.dev',
      evidenceDigest: 'a'.repeat(64),
      spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      instance: 'i-02',
      keys,
      retiredIdentity: overrides.retiredIdentity ?? [await retiredFrom('i-01')],
      retiredReceipt: overrides.retiredReceipt ?? [await retiredFrom('i-01')],
    });
  };

  it('publishes each retired key with the instance it served and when it was retired', async () => {
    const identity = await withHistory();
    const checked = await verifyIdentityDocument({ raw: JSON.parse(JSON.stringify(identity)) });

    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.document.keys.retiredIdentity).toHaveLength(1);
    expect(checked.document.keys.retiredReceipt?.[0]).toMatchObject({
      instance: 'i-01',
      retiredAt: '2026-12-24T09:00:00.000Z',
    });
    // The lists are what a reader resolves a signer across, newest lifetime's key
    // first: the one in force, then the ones that preceded it.
    expect(publishedKeys(checked.document, 'receipt').map((key) => key.kid)).toEqual([
      identity.keys.receipt.kid,
      identity.keys.retiredReceipt?.[0]?.kid,
    ]);
    expect(publishedKeys(checked.document, 'identity')).toHaveLength(2);
  });

  it('leaves both lists out where there is no history, rather than publishing an empty one', async () => {
    const identity = await withHistory({ retiredIdentity: [], retiredReceipt: [] });

    // An absent list and an empty one would be the same claim and different
    // bytes, and two peers' archives of one deployment must not differ over that.
    expect(identity.keys).not.toHaveProperty('retiredIdentity');
    expect(identity.keys).not.toHaveProperty('retiredReceipt');
    expect(publishedKeys(identity, 'identity').map((key) => key.kid)).toEqual([identity.keys.identity.kid]);
  });

  it('refuses a retired key id that is not the thumbprint of the key it labels', async () => {
    const identity = await withHistory();
    const relabelled = JSON.parse(JSON.stringify(identity)) as IdentityDocument;
    const entry = relabelled.keys.retiredReceipt?.[0];
    if (entry === undefined) throw new Error('the fixture publishes no retired receipt key');
    entry.kid = 'not-a-thumbprint';

    // The sharpest form of the thumbprint rule: this list is what a span of an
    // earlier lifetime is verified against, so a `kid` that does not label the key
    // beside it would let a document vouch for a signature that key cannot have made.
    expect(await verifyIdentityDocument({ raw: relabelled })).toMatchObject({ ok: false, reason: 'signature' });
  });

  it.each(['instance', 'retiredAt'] as const)('refuses a retired key that names no %s', async (field) => {
    const identity = await withHistory();
    const stripped = JSON.parse(JSON.stringify(identity)) as IdentityDocument;
    const entry = stripped.keys.retiredIdentity?.[0] as Record<string, unknown> | undefined;
    if (entry === undefined) throw new Error('the fixture publishes no retired identity key');
    delete entry[field];

    expect(await verifyIdentityDocument({ raw: stripped })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('refuses a retired list that is not a list of keys', async () => {
    const identity = await withHistory();
    const broken = { ...identity, keys: { ...identity.keys, retiredReceipt: 'one key' } };

    expect(await verifyIdentityDocument({ raw: broken })).toMatchObject({ ok: false, reason: 'malformed' });
  });
});
