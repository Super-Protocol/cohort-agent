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
  /**
   * The agent passport chain, root first (ADR-005, SUP-1247).
   *
   * The gate carries it and reads nothing out of it: what a scope permits is a question about
   * this organization's boundary, which is the node's, and the `passport.*` receipts belong
   * where the check happens. A caller that presents none is refused by the node, not here —
   * one component decides what a passport means.
   */
  passportChain?: unknown;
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
  /**
   * The node refused the caller — a passport chain it would not accept. It is BLOCKED like an
   * attestation refusal, and it carries the node's own decision rather than an
   * `AttestationReason` the gate would have had to invent for a check it did not run.
   */
  | { outcome: 'BLOCKED'; decision: unknown }
  | HandshakeRefusal;
