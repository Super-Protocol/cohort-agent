import { describe, expect, it } from 'vitest';
import { buildIdentityDocument, identityHashOf, svidOf, verifyIdentityDocument } from '../identity.js';
import { generateNodeKeys } from '../keys.js';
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
