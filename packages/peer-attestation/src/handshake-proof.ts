import { CompactSign, compactVerify, decodeProtectedHeader } from 'jose';
import { type JsonValue, jcs, jcsBytes } from './jcs.js';
import { importPublicKey, type NodeKey } from './keys.js';
import type { AttestationReason, AttestationStage, IdentityDocument } from './types.js';

/**
 * What a caller signs to prove it holds the key its identity document lists.
 *
 * Both hostnames are inside the signature, so a proof captured by one callee cannot be
 * replayed against another, and the exchange hash is inside it, so the admitted request is the
 * request that was proven for (architecture section 2.4).
 */
export interface HandshakeBinding {
  nonce: string;
  calleeHost: string;
  callerHost: string;
  /** SHA-256 over the canonical AuthZEN exchange request (architecture section 4.3). */
  exchangeHash: string;
}

export function signHandshakeProof(binding: HandshakeBinding, key: NodeKey): Promise<string> {
  return new CompactSign(jcsBytes(binding as unknown as JsonValue))
    .setProtectedHeader({ alg: 'ES256', kid: key.kid })
    .sign(key.privateKey);
}

export type ProofCheck =
  | { ok: true }
  | { ok: false; stage: AttestationStage; reason: AttestationReason; detail: string };

export interface VerifyHandshakeProofParams {
  jws: string;
  /** What the callee computed itself; never read from the proof. */
  expected: HandshakeBinding;
  /** The caller's identity document, as fetched over the pinned channel. */
  identity: IdentityDocument;
  /** The key id the caller named in its hello. */
  keyId: string;
}

/**
 * Checks a `HandshakeProve` JWS.
 *
 * The key comes from the identity document the callee fetched itself; nothing in the proof
 * chooses it. The payload must be the canonical form of the binding the callee computed, so a
 * proof over a different nonce, a different pair of hostnames or a different request is a
 * mismatch rather than a signature failure, and the receipt says which.
 */
export async function verifyHandshakeProof(params: VerifyHandshakeProofParams): Promise<ProofCheck> {
  const listed = params.identity.keys.identity;
  if (listed.kid !== params.keyId) {
    return {
      ok: false,
      stage: 'key-binding',
      reason: 'key-binding.key-not-listed',
      detail: `${params.identity.hostname} lists identity key ${listed.kid}, not the ${params.keyId} the caller named`,
    };
  }

  let header: { alg?: string; kid?: string };
  try {
    header = decodeProtectedHeader(params.jws);
  } catch (error) {
    return { ok: false, stage: 'proof', reason: 'proof.malformed', detail: (error as Error).message };
  }
  if (header.kid !== params.keyId) {
    return {
      ok: false,
      stage: 'proof',
      reason: 'proof.key-mismatch',
      detail: `the proof is signed by ${String(header.kid)} where the caller named ${params.keyId}`,
    };
  }

  let payload: string;
  try {
    const key = await importPublicKey(listed.jwk, listed.kid);
    const verified = await compactVerify(params.jws, key, { algorithms: ['ES256'] });
    payload = new TextDecoder().decode(verified.payload);
  } catch (error) {
    return { ok: false, stage: 'proof', reason: 'proof.signature', detail: (error as Error).message };
  }

  if (payload !== jcs(params.expected as unknown as JsonValue)) {
    return {
      ok: false,
      stage: 'proof',
      reason: 'proof.binding-mismatch',
      detail: 'the proof is over a different nonce, hostname pair or exchange request',
    };
  }

  return { ok: true };
}
