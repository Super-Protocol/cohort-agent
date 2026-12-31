/**
 * TypeScript shapes of the boundary messages in `../a2a/`. The JSON Schemas are authoritative:
 * these types exist so that code that has already validated a payload can read it, and the
 * conformance test in `test/types.test.ts` keeps the two in step.
 */

/** Every string that crosses the boundary matches this (architecture 5.2 rule 2). */
export const TOKEN_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export type Token = string;

export const OUTPUT_KINDS = ['aggregate', 'range', 'psi-cardinality'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];

export const CRITERION_OPS = ['eq', 'in', 'gte', 'lte', 'between'] as const;
export type CriterionOp = (typeof CRITERION_OPS)[number];

export interface CountRange {
  kind: 'range';
  low: number;
  high: number;
  width: number;
}

export interface SuppressedCount {
  kind: 'suppressed';
  k: number;
}

export interface ShareRange {
  kind: 'range';
  low: number;
  high: number;
  width: number;
}

export interface CohortCriteria {
  messageType: 'CohortCriteria';
  exchangeHash: string;
  purpose: Token;
  outputKind: OutputKind;
  attributeClasses: Token[];
  criteria: Array<{
    id: Token;
    op: CriterionOp;
    value: Token | Token[] | { low: number; high: number };
  }>;
}

export interface LabRequest {
  messageType: 'LabRequest';
  exchangeHash: string;
  cohortHandle: string;
  attributeClass: Token;
  psi: {
    protocol: 'ecdh-psi-p256';
    dataStructure: 'raw';
    revealIntersection: false;
    outputKind: 'psi-cardinality';
  };
  passportChain: string[];
}

export interface PsiRound {
  messageType: 'PsiRound';
  exchangeHash: string;
  cohortHandle: string;
  protocol: 'ecdh-psi-p256';
  round: number;
  payload: string;
}

export interface CohortResult {
  messageType: 'CohortResult';
  exchangeHash: string;
  cohortHandle: string;
  cohortSize: CountRange | SuppressedCount;
  dropoutFactor: Array<{ criterionId: Token; share: ShareRange }>;
  provenance: {
    psiResultHash?: string;
    policyHash: string;
    receiptSpanIds: string[];
  };
}

export type BoundaryMessage = CohortCriteria | LabRequest | PsiRound | CohortResult;

/** The schema names the Agent Card advertises, in the order of architecture 5.1. */
export const SCHEMA_NAMES = ['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult'] as const;

/**
 * The A2A protocol version the Agent Card declares (ADR-004).
 *
 * Here rather than in the gate that serves the card, because the node's own
 * standards facts name it too (`GET /internal/console/facts`, ADR-010 §9) and a
 * version a screen reads from a second constant is a version that can disagree
 * with the card a peer actually fetches.
 */
export const A2A_PROTOCOL_VERSION = '0.3.0';
export type SchemaName = (typeof SCHEMA_NAMES)[number];

export type MessageOf<N extends SchemaName> = Extract<BoundaryMessage, { messageType: N }>;
