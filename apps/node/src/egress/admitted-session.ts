import type { AdmittedSession } from '@cohort-agent/egress';
import { boundaryHash, type ExchangeProposal, type HandshakeDecision } from '@cohort-agent/schemas';

/** A session lives as long as the gate's, which is fifteen minutes (SUP-1242). */
export const DEFAULT_SESSION_TTL_MS = 15 * 60_000;

export interface AdmittedSessionArgs {
  /** The ADMITTED decision this session comes from. */
  readonly decision: HandshakeDecision;
  /**
   * The proposal that was admitted.
   *
   * The caller's, not the decision's: a responder may raise `minSampleSize` and
   * `roundingWidth` with a counter-proposal, and the side that followed one knows
   * the raised values. Passing the admitted proposal in keeps the gateway bound to
   * what was agreed rather than to what was first asked — and `k` and the width
   * still never come from a message (ADR-004 decision 3).
   */
  readonly proposal: ExchangeProposal;
  readonly peerSpiffeId: string;
  readonly policyHash: string;
  readonly cohortHandle?: string;
  readonly passportChain?: readonly string[];
  readonly now?: number;
  readonly ttlMs?: number;
}

/**
 * The session the egress gateway bounds a message against, built from what the
 * handshake admitted.
 *
 * `exchangeHash` crosses between the two spellings of a digest on the way: the
 * handshake documents write `sha256/<base64url>` and the A2A messages write 64
 * hex (`boundaryHash`, `packages/schemas/src/common.ts`). Doing it here and only
 * here is what keeps the gateway's request-basis rule comparing like with like.
 */
export function admittedSessionFrom(args: AdmittedSessionArgs): AdmittedSession {
  if (args.decision.outcome !== 'ADMITTED') {
    throw new Error(`a ${args.decision.outcome} handshake admits no session`);
  }
  const now = args.now ?? Date.now();
  return {
    sessionId: args.decision.sessionId ?? '',
    exchangeHash: boundaryHash(args.decision.exchangeHash),
    ...(args.cohortHandle === undefined ? {} : { cohortHandle: args.cohortHandle }),
    peerSpiffeId: args.peerSpiffeId,
    scope: {
      attributeClasses: [...args.proposal.attributeClasses],
      // One output kind was proposed and one was admitted. The gateway is given
      // exactly that, so a message cannot widen the session by naming another.
      outputKinds: [args.proposal.outputKind],
      minSampleSize: args.proposal.minSampleSize,
      roundingWidth: args.proposal.roundingWidth,
      notAfter: new Date(now + (args.ttlMs ?? DEFAULT_SESSION_TTL_MS)).toISOString(),
    },
    passportChain: [...(args.passportChain ?? [])],
    policyHash: args.policyHash,
  };
}
