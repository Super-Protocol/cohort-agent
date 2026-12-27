import { describe, expect, it } from 'vitest';
import { buildIdentityDocument, verifyIdentityDocument } from '../identity.js';
import { generateNodeKey } from '../keys.js';

const HOST = 'clinic.swarm.superprotocol.dev';
const DIGEST = 'f'.repeat(64);

async function document() {
  const receiptKey = await generateNodeKey();
  const identityKey = await generateNodeKey();
  return {
    receiptKey,
    identityKey,
    doc: await buildIdentityDocument({
      hostname: HOST,
      evidenceDigest: DIGEST,
      spiffeId: `spiffe://${HOST}/cohort-agent/clinic/0123456789ab`,
      instance: 'instance-1',
      identityKey,
      receiptKey,
      issuedAt: '2026-12-27T12:00:00.000Z',
    }),
  };
}

describe('identity.json', () => {
  it('lists both keys and is signed by the receipt key', async () => {
    const { doc, receiptKey } = await document();
    expect(doc.keys.receipt.kid).toBe(receiptKey.kid);
    const check = await verifyIdentityDocument(doc, { hostname: HOST, evidenceDigest: DIGEST });
    expect(check.ok).toBe(true);
    expect(check.receiptKid).toBe(receiptKey.kid);
  });

  it('rejects a document that names another hostname than the one it was fetched from', async () => {
    const { doc } = await document();
    const check = await verifyIdentityDocument(doc, { hostname: 'lab-a.swarm.superprotocol.dev' });
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('hostname');
  });

  it('rejects a document that names another evidence digest', async () => {
    const { doc } = await document();
    const check = await verifyIdentityDocument(doc, { evidenceDigest: 'a'.repeat(64) });
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('digest');
  });

  it('rejects a document whose digest was edited after signing', async () => {
    const { doc } = await document();
    const check = await verifyIdentityDocument({ ...doc, evidenceDigest: 'a'.repeat(64) });
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('signature');
  });

  it('rejects a document whose receipt key was swapped for another', async () => {
    const { doc } = await document();
    const other = await generateNodeKey();
    const check = await verifyIdentityDocument({
      ...doc,
      keys: { ...doc.keys, receipt: other.publicJwk },
    });
    expect(check.ok).toBe(false);
  });

  it('rejects an unsigned document', async () => {
    const { doc } = await document();
    const { signature: _dropped, ...unsigned } = doc;
    const check = await verifyIdentityDocument(unsigned);
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('no signature');
  });
});
