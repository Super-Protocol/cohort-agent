import { calculateJwkThumbprint, exportJWK, importJWK, type JWK } from 'jose';
import type { CryptoKeyRef } from './webcrypto.js';

export const RECEIPT_KEY_ALG = 'ES256';

/**
 * A key pair generated inside the attested workload at start (ADR-001 item 3). The private key is
 * non-extractable: WebCrypto applies `extractable: false` to the private key only, so the public
 * JWK can still be published in `identity.json` while the private key cannot leave the process.
 */
export interface NodeKeyPair {
  /** JWK thumbprint (RFC 7638) of the public key. */
  kid: string;
  publicJwk: JWK;
  privateKey: CryptoKeyRef;
  publicKey: CryptoKeyRef;
}

export type KeyPurpose = 'receipt' | 'identity';

/**
 * Generate one of the node's two keys. They are separate on purpose (ADR-006): a compromise of
 * the long-lived A2A identity key must not also forge history.
 *
 * SUP-1242 owns the gate's use of the identity key; this module is the one generator for both, so
 * that `identity.json` always lists keys that exist in exactly one place.
 */
export async function generateNodeKey(): Promise<NodeKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicJwk = await exportJWK(pair.publicKey);
  publicJwk.alg = RECEIPT_KEY_ALG;
  publicJwk.use = 'sig';
  const kid = await calculateJwkThumbprint(publicJwk, 'sha256');
  publicJwk.kid = kid;
  return { kid, publicJwk, privateKey: pair.privateKey, publicKey: pair.publicKey };
}

/** Import a published public JWK for verification. Used by `verify` and by the bundle checks. */
export async function importPublicKey(jwk: JWK): Promise<CryptoKeyRef> {
  const key = await importJWK(jwk, RECEIPT_KEY_ALG);
  if (key instanceof Uint8Array) throw new TypeError('receipt key did not import as a CryptoKey');
  return key as CryptoKeyRef;
}
