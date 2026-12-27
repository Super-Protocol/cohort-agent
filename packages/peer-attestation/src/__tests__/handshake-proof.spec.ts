import { describe, expect, it } from 'vitest';
import { type HandshakeBinding, signHandshakeProof, verifyHandshakeProof } from '../handshake-proof.js';
import { buildIdentityDocument } from '../identity.js';
import { generateNodeKeys, type NodeKeys } from '../keys.js';
import type { IdentityDocument } from '../types.js';

const binding: HandshakeBinding = {
  nonce: 'bm9uY2U',
  calleeHost: 'pharma.conf-apps.superprotocol.dev',
  callerHost: 'clinic.conf-apps.superprotocol.dev',
  exchangeHash: 'sha256/Zm9v',
};

async function caller(): Promise<{ keys: NodeKeys; identity: IdentityDocument }> {
  const keys = await generateNodeKeys();
  const identity = await buildIdentityDocument({
    hostname: binding.callerHost,
    evidenceDigest: 'a'.repeat(64),
    spiffeId: `spiffe://${binding.callerHost}/cohort-agent/node/45ef61b52212`,
    instance: 'i-01',
    keys,
  });
  return { keys, identity };
}

describe('handshake proof', () => {
  it('accepts a proof over the binding the callee computed', async () => {
    const { keys, identity } = await caller();
    const jws = await signHandshakeProof(binding, keys.identity);
    expect(await verifyHandshakeProof({ jws, expected: binding, identity, keyId: keys.identity.kid })).toEqual({
      ok: true,
    });
  });

  it.each([
    ['nonce', { nonce: 'b3RoZXI' }],
    ['callee hostname', { calleeHost: 'lab-b.conf-apps.superprotocol.dev' }],
    ['caller hostname', { callerHost: 'lab-b.conf-apps.superprotocol.dev' }],
    ['exchange request', { exchangeHash: 'sha256/YmFy' }],
  ])('refuses a proof whose %s differs from what the callee expects', async (_label, override) => {
    const { keys, identity } = await caller();
    const jws = await signHandshakeProof({ ...binding, ...override }, keys.identity);
    expect(await verifyHandshakeProof({ jws, expected: binding, identity, keyId: keys.identity.kid })).toMatchObject({
      ok: false,
      reason: 'proof.binding-mismatch',
    });
  });

  it('refuses a proof signed by a key the identity document does not list', async () => {
    const { identity } = await caller();
    const other = await generateNodeKeys();
    const jws = await signHandshakeProof(binding, other.identity);
    const checked = await verifyHandshakeProof({
      jws,
      expected: binding,
      identity,
      keyId: identity.keys.identity.kid,
    });
    expect(checked).toMatchObject({ ok: false, reason: 'proof.key-mismatch' });
  });

  it('refuses a caller that names a key id the document does not publish', async () => {
    const { keys, identity } = await caller();
    const jws = await signHandshakeProof(binding, keys.identity);
    const checked = await verifyHandshakeProof({ jws, expected: binding, identity, keyId: 'someone-elses-kid' });
    expect(checked).toMatchObject({ ok: false, reason: 'key-binding.key-not-listed' });
  });

  it('refuses a proof signed by the receipt key instead of the identity key', async () => {
    const { keys, identity } = await caller();
    const jws = await signHandshakeProof(binding, keys.receipt);
    const checked = await verifyHandshakeProof({
      jws,
      expected: binding,
      identity,
      keyId: keys.identity.kid,
    });
    expect(checked).toMatchObject({ ok: false, reason: 'proof.key-mismatch' });
  });

  it('refuses something that is not a JWS', async () => {
    const { keys, identity } = await caller();
    const checked = await verifyHandshakeProof({
      jws: 'not.a.jws',
      expected: binding,
      identity,
      keyId: keys.identity.kid,
    });
    expect(checked).toMatchObject({ ok: false, reason: 'proof.malformed' });
  });
});
