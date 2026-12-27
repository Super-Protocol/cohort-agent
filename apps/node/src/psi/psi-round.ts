import { type PsiRound, sharedValidator } from '@cohort-agent/schemas';

/**
 * The `PsiRound` message, in and out of an A2A envelope (architecture 5.1).
 *
 * Outbound, the envelope is built here and the **egress gateway** is what validates it; this
 * module never sends. Inbound, the payload is validated against the published schema before
 * anything reads a field off it, because the egress rules bound what leaves and say nothing about
 * what arrives: a peer's message is checked on the way in by the same published document its own
 * gateway checked it against on the way out.
 */

export class PsiRoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PsiRoundError';
  }
}

export interface PsiRoundFacts {
  readonly exchangeHash: string;
  readonly cohortHandle: string;
  readonly round: 1 | 2;
  readonly payload: Uint8Array;
}

export function psiRoundMessage(facts: PsiRoundFacts): PsiRound {
  return {
    messageType: 'PsiRound',
    exchangeHash: facts.exchangeHash,
    cohortHandle: facts.cohortHandle,
    protocol: 'ecdh-psi-p256',
    round: facts.round,
    payload: Buffer.from(facts.payload).toString('base64'),
  };
}

/** A2A, DataPart only (ADR-004 decision 1). One part, because one message is one answer. */
export function dataEnvelope(messageId: string, payload: unknown): unknown {
  return { kind: 'message', messageId, role: 'agent', parts: [{ kind: 'data', data: payload }] };
}

/**
 * Read a `PsiRound` out of an envelope a peer sent, refusing anything the published schema does
 * not describe.
 */
export function readPsiRound(envelope: unknown, expected: { round: 1 | 2 }): PsiRound {
  const parts = dataPartsOf(envelope);
  if (parts.length !== 1) {
    throw new PsiRoundError(`the envelope carries ${parts.length} data parts, one is expected`);
  }
  const payload = parts[0];
  const check = sharedValidator().validate('PsiRound', payload);
  if (!check.valid) {
    throw new PsiRoundError(`the payload is not a PsiRound: ${check.errors.join('; ')}`);
  }
  const round = payload as PsiRound;
  if (round.round !== expected.round) {
    throw new PsiRoundError(`round ${round.round} arrived where round ${expected.round} was expected`);
  }
  return round;
}

/** The protocol bytes of a round, decoded. */
export function payloadOf(round: PsiRound): Uint8Array {
  return new Uint8Array(Buffer.from(round.payload, 'base64'));
}

function dataPartsOf(envelope: unknown): unknown[] {
  if (envelope === null || typeof envelope !== 'object') {
    throw new PsiRoundError('the answer is not an A2A envelope');
  }
  const parts = (envelope as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) {
    throw new PsiRoundError('the answer carries no parts');
  }
  return parts.map((part) => {
    if (part === null || typeof part !== 'object' || (part as { kind?: unknown }).kind !== 'data') {
      throw new PsiRoundError('the answer carries a part that is not a DataPart');
    }
    return (part as { data?: unknown }).data;
  });
}
