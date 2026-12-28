import type { webcrypto } from 'node:crypto';

/**
 * Web Crypto, resolved at call time from `globalThis`.
 *
 * `jose` reaches for `globalThis.crypto.subtle` on every operation, and a `CryptoKey` from one
 * implementation is rejected by another. So key generation, hashing and signing here must come
 * from the same place `jose` looks, not from `node:crypto` directly: in the image that is
 * Node's own Web Crypto, and under this package's evidence fixtures — which install
 * `@peculiar/webcrypto`, because `@peculiar/x509` can only export a key its own provider
 * created — it is that one. Resolving per call rather than at import keeps it correct whichever
 * order the modules load in.
 */
export function subtle(): SubtleCrypto {
  const available = globalThis.crypto?.subtle;
  if (!available) {
    throw new Error('Web Crypto SubtleCrypto is not available in this environment');
  }
  return available;
}

export function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/**
 * The Web Crypto types, named where they come from.
 *
 * The workspace compiles with `lib: ["es2023"]` and `types: ["node"]` — no DOM — so these are
 * not global here. Aliasing them once is cheaper than adding the whole DOM to a package that
 * runs only in Node.
 */
export type Crypto = webcrypto.Crypto;
export type CryptoKey = webcrypto.CryptoKey;
export type CryptoKeyPair = webcrypto.CryptoKeyPair;
export type RsaHashedKeyGenParams = webcrypto.RsaHashedKeyGenParams;
export type SubtleCrypto = webcrypto.SubtleCrypto;
