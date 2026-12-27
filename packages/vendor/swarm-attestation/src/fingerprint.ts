import { sha256 } from '@noble/hashes/sha2';

const FINGERPRINT_RE = /^sha256\/[A-Za-z0-9_-]+$/;

export function isFingerprint(value: unknown): value is string {
  return typeof value === 'string' && FINGERPRINT_RE.test(value);
}

export function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < buf.length; i++) {
    bin += String.fromCharCode(buf[i]!);
  }
  const b64 = btoa(bin);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function sha256Fingerprint(der: ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto is not available in this environment');
  }
  const view = der instanceof Uint8Array ? der : new Uint8Array(der);
  const buf = new ArrayBuffer(view.byteLength);
  new Uint8Array(buf).set(view);
  const digest = await subtle.digest('SHA-256', buf);
  return `sha256/${base64UrlEncode(digest)}`;
}

/**
 * Unpadded base64url SHA-256 of raw octets — the encoding every octet string
 * uses on the TACRA wire (`statement_hash`, `subject_hash`,
 * `node_cert_fingerprint`), as opposed to the `sha256/<base64url>` framing the
 * published web bundle carries.
 *
 * Synchronous on purpose: the binding checks compare several of these per
 * request, and `@noble/hashes` is already a dependency for the secp256k1
 * fallback, so this needs neither Web Crypto nor an async seam in the browser.
 */
export function sha256Base64Url(octets: ArrayBuffer | Uint8Array): string {
  const view = octets instanceof Uint8Array ? octets : new Uint8Array(octets);
  return base64UrlEncode(sha256(view));
}

export function fingerprintsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
