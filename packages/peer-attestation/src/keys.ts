import { calculateJwkThumbprint, exportJWK, importJWK, type JWK } from 'jose';
import type { CryptoKey, CryptoKeyPair } from './webcrypto.js';
import { subtle } from './webcrypto.js';

export interface NodeKey {
  /** RFC 7638 thumbprint — the `kid` a peer names and a receipt records. */
  kid: string;
  publicJwk: JWK;
  /** Non-extractable: the private half cannot leave the workload, not even into a log. */
  privateKey: CryptoKey;
}

export interface NodeKeys {
  /** Signs handshake proofs and A2A client requests. */
  identity: NodeKey;
  /** Signs receipt spans and the identity document (ADR-006 keeps the two keys separate). */
  receipt: NodeKey;
}

const ES256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/**
 * Generates the node's two keys inside the workload.
 *
 * Nothing imports them from configuration: a key that existed before the deployment did could
 * not be bound to that deployment's evidence (ADR-001 item 3). They live for the life of the
 * process, are non-extractable, and are published — public halves only — in `identity.json`.
 */
export async function generateNodeKeys(): Promise<NodeKeys> {
  const [identity, receipt] = await Promise.all([generateNodeKey(), generateNodeKey()]);
  return { identity, receipt };
}

export async function generateNodeKey(): Promise<NodeKey> {
  const pair = (await subtle().generateKey(ES256, false, ['sign', 'verify'])) as CryptoKeyPair;
  const publicJwk = (await exportJWK(pair.publicKey)) as JWK;
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';
  const kid = await calculateJwkThumbprint(publicJwk, 'sha256');
  publicJwk.kid = kid;
  return { kid, publicJwk, privateKey: pair.privateKey };
}

/** Imports a public JWK and checks that its thumbprint is the `kid` the document claims. */
export async function importPublicKey(jwk: JWK, expectedKid: string): Promise<CryptoKey> {
  const thumbprint = await calculateJwkThumbprint(jwk, 'sha256');
  if (thumbprint !== expectedKid) {
    throw new Error(`key id ${expectedKid} is not the RFC 7638 thumbprint of the key it labels (${thumbprint})`);
  }
  const key = await importJWK({ ...jwk, kid: undefined }, 'ES256');
  if (ArrayBuffer.isView(key)) {
    throw new Error('expected an asymmetric public key, got symmetric key material');
  }
  return key as CryptoKey;
}
