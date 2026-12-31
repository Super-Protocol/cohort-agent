/**
 * Why a passport chain was refused, and where.
 *
 * Stable and machine-readable, the same shape `AttestationReason` has (SUP-1242): the receipt
 * and the dashboard render these, and `detail` is prose for a human reading a log. A refusal
 * here is **BLOCKED**, never DECLINED — a forged or widened passport is a caller this node
 * refuses to serve, not a boundary that declined to intersect, and only one of the two belongs
 * on screen as a privacy decision (ADR-001 item 5, ADR-003 item 4).
 */
export type PassportStage =
  /** Configuration or protocol, before any token was read. */
  | 'pre-check'
  /** The token did not parse, or its header is not one this application signs. */
  | 'decode'
  /** The issuer's identity document could not be obtained or is not that issuer's. */
  | 'issuer'
  | 'signature'
  /** Times, audience and the shape of the claims. */
  | 'claims'
  /**
   * Binding to the holder's key, to the exchange request, and — for a later
   * message on an admitted session — to the chain the receiver admitted at
   * prove time.
   */
  | 'binding'
  /** The narrowing rule between two adjacent links. */
  | 'narrowing'
  /** The exchange request asks for more than the passport carries. */
  | 'request';

export type PassportReason =
  | 'passport.missing'
  | 'passport.chain-too-long'
  | 'passport.malformed'
  | 'passport.unsupported-algorithm'
  | 'passport.key-mismatch'
  | 'passport.signature'
  | 'passport.issuer-unresolved'
  | 'passport.issuer-mismatch'
  | 'passport.expired'
  | 'passport.not-yet-valid'
  | 'passport.lifetime-too-long'
  | 'passport.audience-mismatch'
  | 'passport.holder-mismatch'
  | 'passport.exchange-mismatch'
  | 'passport.depth-exceeded'
  | 'passport.chain-broken'
  | 'passport.scope-widened'
  | 'passport.scope-empty'
  | 'passport.request-outside-scope'
  /**
   * A message declared a chain other than the one its receiver admitted for this
   * caller and session (SUP-1401). Not a verification failure of the chain
   * itself: the tokens are never read, because the only chain this exchange may
   * be driven under is the one already verified at prove time.
   */
  | 'passport.chain-not-admitted';

export interface PassportRefusal {
  ok: false;
  stage: PassportStage;
  reason: PassportReason;
  /** Prose for a human; never parsed. */
  detail: string;
  /** Which link of the chain failed, counting the root as 0. Absent for a whole-chain failure. */
  link?: number;
}

export function refuse(stage: PassportStage, reason: PassportReason, detail: string, link?: number): PassportRefusal {
  return link === undefined ? { ok: false, stage, reason, detail } : { ok: false, stage, reason, detail, link };
}

/**
 * An issuer refused to sign a passport that would widen its own scope.
 *
 * Thrown rather than returned: a node asking its own issuer for more than it holds is a bug in
 * this code, not a message from a peer, and it must not be possible to ignore the answer.
 */
export class PassportIssueError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(details.length > 0 ? `${message}\n${details.map((detail) => `  - ${detail}`).join('\n')}` : message);
    this.name = 'PassportIssueError';
    this.details = details;
  }
}
