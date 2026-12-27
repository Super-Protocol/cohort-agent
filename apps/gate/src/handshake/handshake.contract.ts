import type { AttestationReason, AttestationStage } from '@cohort-agent/peer-attestation';

/**
 * `HandshakeHello` — what a caller sends first (architecture section 2.4).
 *
 * The exchange request itself is **not** here, only its hash: the callee has not verified the
 * caller yet, and BLOCKED must mean no exchange request body was received, let alone evaluated
 * (section 2.5). The body travels with `HandshakeProve`, where the hash in the signature pins
 * it to the request this hello announced.
 */
export interface HandshakeHello {
  callerHost: string;
  callerKeyId: string;
  callerPolicyHash: string;
  callerPolicySigner: string;
  /** SHA-256 over the canonical AuthZEN exchange request (architecture section 4.3). */
  exchangeHash: string;
}

export interface HandshakeChallenge {
  nonce: string;
  calleeHost: string;
  expiresAt: string;
}

/** `HandshakeProve` — the caller's proof of possession plus the request it is a proof for. */
export interface HandshakeProve {
  nonce: string;
  /** Compact JWS over JCS({nonce, calleeHost, callerHost, exchangeHash}). */
  jws: string;
  exchangeRequest: unknown;
}

export interface HandshakeRefusal {
  outcome: 'BLOCKED' | 'ERROR';
  stage: AttestationStage;
  reason: AttestationReason;
  detail: string;
}

export type HelloResult = { outcome: 'CHALLENGED'; challenge: HandshakeChallenge } | HandshakeRefusal;

export type ProveResult =
  | { outcome: 'ADMITTED'; sessionId: string; decision: unknown }
  | { outcome: 'DECLINED'; decision: unknown }
  | HandshakeRefusal;
