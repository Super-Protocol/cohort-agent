import type { webcrypto } from 'node:crypto';

/**
 * `CryptoKey` is not a global in the Node type definitions without the DOM library, and a Node
 * service has no business pulling DOM globals in. The WebCrypto key type is the same type.
 */
export type CryptoKeyRef = webcrypto.CryptoKey;
