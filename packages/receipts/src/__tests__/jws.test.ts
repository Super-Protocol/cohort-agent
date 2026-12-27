import { describe, expect, it } from 'vitest';
import { RECEIPT_JWS_TYP, signDetached, verifyDetached } from '../jws.js';
import { generateNodeKey, importPublicKey } from '../keys.js';

const encoder = new TextEncoder();
const payload = encoder.encode('{"resource":{},"scope":{},"span":{"spanId":"0123456789abcdef"}}');

describe('detached receipt signatures', () => {
  it('round-trips a signature over the exact payload bytes', async () => {
    const key = await generateNodeKey();
    const jws = await signDetached(payload, key.privateKey, key.kid);
    expect(jws.split('.')[1]).toBe('');
    const verified = await verifyDetached(jws, payload, await importPublicKey(key.publicJwk));
    expect(verified.ok).toBe(true);
    expect(verified.kid).toBe(key.kid);
  });

  it('names the receipt type in the protected header', async () => {
    const key = await generateNodeKey();
    const jws = await signDetached(payload, key.privateKey, key.kid);
    const header = JSON.parse(Buffer.from(jws.split('.')[0] ?? '', 'base64url').toString('utf8'));
    expect(header).toMatchObject({ alg: 'ES256', kid: key.kid, typ: RECEIPT_JWS_TYP, b64: false });
    expect(header.crit).toEqual(['b64']);
  });

  it('fails when a single byte of the payload changes', async () => {
    const key = await generateNodeKey();
    const jws = await signDetached(payload, key.privateKey, key.kid);
    const tampered = encoder.encode('{"resource":{},"scope":{},"span":{"spanId":"0123456789abcdee"}}');
    const verified = await verifyDetached(jws, tampered, await importPublicKey(key.publicJwk));
    expect(verified.ok).toBe(false);
  });

  it('fails against another node is key', async () => {
    const mine = await generateNodeKey();
    const theirs = await generateNodeKey();
    const jws = await signDetached(payload, mine.privateKey, mine.kid);
    expect((await verifyDetached(jws, payload, await importPublicKey(theirs.publicJwk))).ok).toBe(false);
  });

  it('refuses something that is not a detached JWS', async () => {
    const key = await generateNodeKey();
    const jws = await signDetached(payload, key.privateKey, key.kid);
    const embedded = jws.replace('..', `.${Buffer.from(payload).toString('base64url')}.`);
    const verified = await verifyDetached(embedded, payload, await importPublicKey(key.publicJwk));
    expect(verified.ok).toBe(false);
    expect(verified.reason).toContain('detached');
  });
});

describe('the receipt key', () => {
  it('is non-extractable and published as a public JWK with its thumbprint', async () => {
    const key = await generateNodeKey();
    expect(key.privateKey.extractable).toBe(false);
    expect(key.publicJwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect(key.publicJwk.d).toBeUndefined();
    expect(key.publicJwk.kid).toBe(key.kid);
  });

  it('is a different key every time it is generated', async () => {
    const [first, second] = await Promise.all([generateNodeKey(), generateNodeKey()]);
    expect(first.kid).not.toBe(second.kid);
  });
});
