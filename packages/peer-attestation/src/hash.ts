import { base64UrlEncode } from '@super-protocol/swarm-attestation';
import { type JsonValue, jcsBytes } from './jcs.js';
import { subtle } from './webcrypto.js';

/**
 * `sha256/<base64url>` — the framing the platform's evidence bundle uses for the TLS
 * fingerprint, reused for every hash this package puts into a receipt so a reader never has to
 * guess the encoding.
 */
export async function sha256Of(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await subtle().digest('SHA-256', buffer);
  return `sha256/${base64UrlEncode(digest)}`;
}

export function sha256OfText(text: string): Promise<string> {
  return sha256Of(new TextEncoder().encode(text));
}

/** SHA-256 over the RFC 8785 canonical form — the hash every signature in a handshake covers. */
export function sha256OfJson(value: JsonValue): Promise<string> {
  return sha256Of(jcsBytes(value));
}

/**
 * The digest as the canonical form writes it: bare lower-case hex.
 *
 * Bundles publish `sha256/<base64url>`; listings and organization packs declare hex. Comparing
 * the two forms directly would never match and every peer would be refused, which reads as
 * tampering. Mirrors `hexDigest` in the marketplace gatekeeper
 * (`apps/marketplace-gatekeeper/src/app/evidence.service.ts`).
 */
export function hexDigest(value: unknown): string {
  if (typeof value !== 'string') return '';
  if (/^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();

  const encoded = value.startsWith('sha256/') ? value.slice('sha256/'.length) : value;
  try {
    return Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('hex');
  } catch {
    return '';
  }
}
