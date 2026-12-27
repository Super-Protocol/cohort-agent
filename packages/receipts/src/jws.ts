import { FlattenedSign, flattenedVerify } from 'jose';
import { RECEIPT_KEY_ALG } from './keys.js';
import type { CryptoKeyRef } from './webcrypto.js';

/** `typ` of a receipt signature, so a receipt JWS cannot be replayed as a token. */
export const RECEIPT_JWS_TYP = 'cohort-receipt+jws';

/**
 * Detached JWS (RFC 7515 Appendix F with RFC 7797 `b64: false`): the signature travels as
 * `protected..signature` and the payload is the bundle's own copy of the OTLP span. Detached is
 * what binds a signature to the file `verify` reads; an embedded payload would put a second copy
 * of every span in the bundle and leave the two free to disagree.
 */
export async function signDetached(
  payload: Uint8Array,
  privateKey: CryptoKeyRef,
  kid: string,
  typ: string = RECEIPT_JWS_TYP,
): Promise<string> {
  const flattened = await new FlattenedSign(payload)
    .setProtectedHeader({ alg: RECEIPT_KEY_ALG, kid, typ, b64: false, crit: ['b64'] })
    .sign(privateKey);
  return `${flattened.protected}..${flattened.signature}`;
}

export interface DetachedVerification {
  ok: boolean;
  kid?: string;
  reason?: string;
}

export async function verifyDetached(
  detached: string,
  payload: Uint8Array,
  publicKey: CryptoKeyRef,
): Promise<DetachedVerification> {
  const segments = detached.split('.');
  if (segments.length !== 3 || segments[1] !== '') {
    return { ok: false, reason: 'not a detached compact JWS' };
  }
  const [protectedHeader, , signature] = segments;
  if (!protectedHeader || !signature) return { ok: false, reason: 'detached JWS is incomplete' };
  try {
    const result = await flattenedVerify({ protected: protectedHeader, payload, signature }, publicKey, {
      crit: { b64: true },
      algorithms: [RECEIPT_KEY_ALG],
    });
    const header = result.protectedHeader;
    if (!header || header.b64 !== false) {
      return { ok: false, reason: 'payload is not declared unencoded' };
    }
    return typeof header.kid === 'string' ? { ok: true, kid: header.kid } : { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'verification failed' };
  }
}
