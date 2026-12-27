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
 * How long a session may carry messages when the decision carries no passport.
 *
 * With a passport the expiry is read from it and this is not used. It survives as the fallback for
 * the one case the decision schema still allows — an ADMITTED outcome with no `passport` — because
 * the alternative is treating such a session as open-ended. It matches the gate's own default
 * session TTL (`COHORT_SESSION_TTL_MS`, 15 minutes), which the node cannot read.
 */
export const SESSION_LIFETIME_MS = 15 * 60_000;

/** A digest as the A2A schemas write one (`common.schema.json#/$defs/sha256`). */
const HEX_SHA256 = /^[a-f0-9]{64}$/;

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
  /**
   * The passport chain this session rests on, newest link last.
   *
   * The gateway reads it for a `LabRequest` and for nothing else (`request-basis`), which is why
   * it stayed empty while no message carried one. A requester passes the chain it presented at
   * prove time (`OutboundHandshakeService.presentedChain`); a responder has the chain the caller
   * presented on its `AdmittedCaller` envelope. Left empty, a `LabRequest` is refused — which is
   * the fail-closed direction, since a chain nobody admitted is worse than none.
   */
  readonly passportChain?: readonly string[];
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
    // `hexDigest` never throws: it answers an empty string for input it cannot decode at all, and
    // base64 decoding is lenient, so a string that is not a digest comes back as a *short* hex
    // one. Checking the shape and not just emptiness is what keeps the failure here, where it
    // names the field, instead of surfacing later as a message the published schema refuses.
    if (!HEX_SHA256.test(value)) {
      throw new AdmittedSessionError(`the handshake's ${name} is not a sha-256 digest`);
    }
  }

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
      notAfter: expiryOf(decision, input.now),
    },
    passportChain: [...(input.passportChain ?? [])],
    policyHash,
  };
}

/**
 * When the session stops being allowed to carry messages.
 *
 * The earlier of the passport's own `exp` and the `notAfter` of the scope it was issued under
 * (ADR-005 item 2 caps `exp - iat` at 15 minutes; a scope's `notAfter` can be further out). A
 * session may outlive neither: past the token it has no credential, and past the scope it has no
 * permission, so the bound is the first of the two rather than the one that happens to be named.
 */
function expiryOf(decision: HandshakeDecision, now: number | undefined): string {
  const passport = decision.passport;
  if (passport === undefined) {
    return new Date((now ?? Date.now()) + SESSION_LIFETIME_MS).toISOString();
  }
  const bounds = [Date.parse(passport.expiresAt), Date.parse(passport.scope.notAfter)].filter(
    (value) => !Number.isNaN(value),
  );
  if (bounds.length === 0) {
    // The schema parses both as ISO-8601, so this is unreachable through a validated decision and
    // is here because an unvalidated one must not produce a session that never expires.
    throw new AdmittedSessionError('the admitted passport carries no readable expiry');
  }
  return new Date(Math.min(...bounds)).toISOString();
}
