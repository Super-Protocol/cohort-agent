import type { BoundaryMessage, OutputKind, SchemaName } from '@cohort-agent/schemas';
import type { PolicyVocabulary } from './vocabulary.js';

/** Rule identifiers, as they appear in the `egress.rule` receipt attribute. */
export const EGRESS_RULES = [
  'envelope-data-parts-only',
  'schema-validation',
  'request-basis',
  /**
   * The admitted session's boundary is still the boundary in force
   * (ADR-010 §4.2).
   *
   * Every other rule here bounds a message against what the handshake admitted,
   * which is the right direction for everything the officer had already decided
   * when the session opened. This one is the exception the operator console
   * creates: an officer who tightens the boundary mid-session has decided
   * something *after* the agreement, and a run admitted under the old meaning
   * hash must not carry another message out under the new one. It is the
   * requester's own half of "apply closes agreements" — the responder's half is
   * the agreement being dropped, which stops the next handshake, and this is what
   * stops the message already in flight.
   */
  'boundary-in-force',
  'string-discipline',
  'no-records',
  'k-threshold',
  'rounding',
  'share-ranges',
  'output-schema',
  'internal-error',
] as const;
export type EgressRuleId = (typeof EGRESS_RULES)[number];

/**
 * What the handshake admitted. `k` and `width` come from here and never from the message, so the
 * gateway cannot be told a different threshold by the thing it is checking (ADR-004 decision 3).
 */
export interface AdmittedSession {
  sessionId: string;
  exchangeHash: string;
  /** Opaque session-scoped handle shared with the peer; absent for the opening message. */
  cohortHandle?: string;
  peerSpiffeId: string;
  scope: {
    attributeClasses: readonly string[];
    outputKinds: readonly OutputKind[];
    /** The admitted minimum sample size; `k` in the rules. */
    minSampleSize: number;
    /** The admitted rounding width; a message may use a wider bucket, never a narrower one. */
    roundingWidth: number;
    /**
     * The admitted share bucket width. `ExchangeContext` (ADR-003) carries no share width today,
     * so this defaults to {@link DEFAULT_SHARE_ROUNDING_WIDTH}.
     */
    shareRoundingWidth?: number;
    /** ISO-8601; the session's passport expiry. */
    notAfter: string;
  };
  /** The passport chain the handshake admitted, newest link last. */
  passportChain: readonly string[];
  policyHash: string;
}

/** A pure egress function bounds one answer; the budget bounds a sequence (ADR-004 decision 7). */
export interface BudgetState {
  /** `CohortResult` messages still allowed on this passport chain. */
  remainingForChain: number;
  /** `CohortResult` messages still allowed for this requester and dataset today. */
  remainingForDay: number;
}

export interface EgressRequest {
  /** The schema the caller declares. A payload that disagrees is dropped by rule 2. */
  schema: SchemaName;
  /** The A2A envelope as it would go on the wire. */
  envelope: unknown;
  session: AdmittedSession;
  /** Required for `CohortResult`; ignored for every other schema. */
  budget?: BudgetState;
}

/**
 * The `egress.message` span attributes (architecture section 7).
 *
 * `budget.remaining` is the budget left after this message; it is `-1` when no budget applies,
 * which is every schema but `CohortResult`. `message.hash` is empty for a rejection, because a
 * refused message is not stored.
 */
export interface EgressReceiptAttributes {
  'message.schema': string;
  'message.hash': string;
  'egress.k': number;
  'egress.width': number;
  'egress.suppressed': boolean;
  'budget.remaining': number;
  'egress.decision': 'allow' | 'reject';
  'egress.rule'?: EgressRuleId;
  'egress.reason'?: string;
}

declare const sealedBrand: unique symbol;

/**
 * An envelope the rules produced. The brand is not constructible outside `seal.ts`, and the
 * registry in that module is what the dispatch checks before a byte leaves (see `gateway.ts`).
 */
export interface SealedEnvelope {
  readonly [sealedBrand]: true;
  readonly envelope: unknown;
  readonly messageHash: string;
  readonly schema: SchemaName;
}

export type EgressDecision =
  | {
      decision: 'allow';
      /** The envelope after normalisation: suppressed or rounded, shares as ranges. */
      sealed: SealedEnvelope;
      payload: BoundaryMessage;
      messageHash: string;
      receipt: EgressReceiptAttributes;
    }
  | {
      decision: 'reject';
      rule: EgressRuleId;
      reason: string;
      receipt: EgressReceiptAttributes;
    };

export interface EgressLimits {
  /** Bytes of canonical JSON, excluding declared opaque fields. An aggregate message is small. */
  maxPayloadBytes: number;
  /** Decoded bytes of an opaque protocol field (`PsiRound.payload`). */
  maxOpaqueBytes: number;
  /** Nesting depth of the payload. */
  maxDepth: number;
}

export const DEFAULT_LIMITS: EgressLimits = {
  maxPayloadBytes: 8 * 1024,
  maxOpaqueBytes: 32 * 1024 * 1024,
  maxDepth: 6,
};

/** `ExchangeContext` has no share width; this is the gateway's own default. */
export const DEFAULT_SHARE_ROUNDING_WIDTH = 0.05;

export interface EgressConfig {
  vocabulary: PolicyVocabulary;
  limits?: Partial<EgressLimits>;
  /** Injected for tests; defaults to `Date.now`. */
  now?: () => number;
  /**
   * The meaning hash of the policy set **in force**, 64 lower-case hex, as the
   * admitted session spells it (ADR-010 §4.2).
   *
   * The rules are a deterministic function of the request and this config, so the
   * live engine does not reach into them: the caller reads the hash in force and
   * passes it. Absent leaves the check off, which is a node with no applied state
   * — nothing can have changed under a session there, because nothing applies a
   * change.
   */
  policyHashInForce?: string;
}
