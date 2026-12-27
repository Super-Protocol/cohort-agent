import type { AdmittedSession } from '@cohort-agent/egress';
import { hexDigest } from '@cohort-agent/peer-attestation';
import type { ExchangeProposal, HandshakeDecision, OutputKind } from '@cohort-agent/schemas';

/**
 * What the handshake admitted, in the shape the egress gateway checks a message against
 * (ADR-004 decision 3).
 *
 * Every field comes from the handshake and none from a message: `k`, the rounding width and the
 * attribute classes are what the two boundaries agreed on, so the gateway cannot be told a
 * different threshold by the thing it is bounding.
 *
 * It is also the one place a digest is re-spelled. The handshake documents write a hash as
 * `sha256/<base64url>` (`sha256Schema`, SUP-1243) and the A2A schemas write it as 64 lower-case
 * hex (`common.schema.json#/$defs/sha256`, SUP-1244). They are the same 32 bytes in two framings,
 * and a session whose `exchangeHash` was in the first framing would never match a message in the
 * second, so `hexDigest` converts here — once, at the seam, rather than at each comparison.
 */

/**
 * How long a session may carry messages after it was admitted.
 *
 * The gate's own session TTL (`COHORT_SESSION_TTL_MS`, 15 minutes by default) is what actually
 * expires the caller's token, and the node cannot read the gate's environment. SUP-1247's passport
 * carries a real `exp` and this constant goes away with it; until then the node bounds a session
 * by the same 15 minutes rather than treating an admitted session as open-ended.
 */
export const SESSION_LIFETIME_MS = 15 * 60_000;

export class AdmittedSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdmittedSessionError';
  }
}

export interface AdmittedSessionInput {
  /** The decision this session rests on. Anything but ADMITTED is refused. */
  readonly decision: HandshakeDecision;
  /** The proposal that was admitted; `k`, the width and the classes come from it. */
  readonly proposal: ExchangeProposal;
  /** SPIFFE id from the peer's identity document, as the verifier observed it. */
  readonly peerSpiffeId: string;
  /** Session-scoped opaque handle both sides use for this cohort. */
  readonly cohortHandle: string;
  /** Meaning hash of the policy set this node evaluated with. */
  readonly policyHash: string;
  /**
   * Output kinds the session carries beyond the one the exchange proposed.
   *
   * A PSI run needs `psi-cardinality` admitted, because the gateway refuses a `PsiRound` on a
   * session that does not carry it (`request-basis`), while the exchange's own `outputKind` is the
   * kind of the *result* — `range` for the storyboard. Cedar declares a `RunPsi` action for
   * exactly this and no reference policy permits it yet, so admitting the kind is the caller's
   * statement rather than a policy decision; gating a run on `RunPsi` is ADR-003's follow-up.
   */
  readonly alsoAdmits?: readonly OutputKind[];
  readonly now?: number;
}

export function admittedSessionOf(input: AdmittedSessionInput): AdmittedSession {
  const { decision, proposal } = input;
  if (decision.outcome !== 'ADMITTED') {
    throw new AdmittedSessionError(`a ${decision.outcome} handshake admits no session`);
  }
  if (decision.sessionId === undefined || decision.sessionId === '') {
    throw new AdmittedSessionError('the handshake was ADMITTED without a session id');
  }
  const exchangeHash = hexDigest(decision.exchangeHash);
  const policyHash = hexDigest(input.policyHash);
  for (const [name, value] of [
    ['exchangeHash', exchangeHash],
    ['policyHash', policyHash],
  ] as const) {
    // `hexDigest` answers an empty string rather than throwing. An empty hash would be compared
    // against a message's and never match, so it is refused here instead of read as tampering.
    if (value === '') throw new AdmittedSessionError(`the handshake's ${name} is not a sha-256 digest`);
  }

  const issuedAt = Date.parse(decision.passport?.issuedAt ?? '');
  const from = Number.isNaN(issuedAt) ? (input.now ?? Date.now()) : issuedAt;

  const outputKinds: OutputKind[] = [proposal.outputKind];
  for (const kind of input.alsoAdmits ?? []) {
    if (!outputKinds.includes(kind)) outputKinds.push(kind);
  }

  return {
    sessionId: decision.sessionId,
    exchangeHash,
    cohortHandle: input.cohortHandle,
    peerSpiffeId: input.peerSpiffeId,
    scope: {
      attributeClasses: [...proposal.attributeClasses],
      outputKinds,
      minSampleSize: proposal.minSampleSize,
      roundingWidth: proposal.roundingWidth,
      notAfter: new Date(from + SESSION_LIFETIME_MS).toISOString(),
    },
    // SUP-1247 issues the passports. The gateway reads this chain for `LabRequest` and for
    // nothing else, so a PSI round and a result are bounded without it — and a `LabRequest` is
    // refused until there is a chain to name, which is the fail-closed direction.
    passportChain: [],
    policyHash,
  };
}
