/**
 * The egress gateway (ADR-004): typed message schemas, the k-threshold rule — the one rule the
 * Lab C listing version disables — rounding, range-only shares and the request-basis check. The
 * single chokepoint between `node` and the network.
 *
 * Owned by SUP-1244.
 */
export { DEFAULT_SESSION_BUDGET, remainingBudget } from './budget.js';
export { type DraftCohortResult, draftSchemaFor } from './draft.js';
export { EgressBypassError } from './errors.js';
export {
  createEgressGateway,
  type EgressGateway,
  type EgressGatewayOptions,
  type EgressSendResult,
  evaluateEgress,
  type PeerDispatch,
} from './gateway.js';
export { messageHash } from './hash.js';
export type { ExactCount } from './rules/counts.js';
// A predicate over a number and a width, exported for `verify`, which carries its own copy of
// the rules it re-checks (ADR-006 consequences). It reads nothing and sends nothing.
export { isOnShareGrid } from './rules/rounding.js';
export type { ExactShare } from './rules/shares.js';
export {
  type AdmittedSession,
  type BudgetState,
  DEFAULT_LIMITS,
  DEFAULT_SHARE_ROUNDING_WIDTH,
  EGRESS_RULES,
  type EgressConfig,
  type EgressDecision,
  type EgressLimits,
  type EgressReceiptAttributes,
  type EgressRequest,
  type EgressRuleId,
  type SealedEnvelope,
} from './types.js';
export { type PolicyVocabulary, toSets, type VocabularySets } from './vocabulary.js';
