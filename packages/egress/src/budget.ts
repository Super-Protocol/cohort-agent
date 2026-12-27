import type { BudgetState } from './types.js';

/**
 * Session budget defaults (ADR-004 decision 7, open question Q13). A pure egress function bounds
 * one answer; repeated queries with shifted criteria compose into more than any single range
 * reveals, so the number of `CohortResult` messages is bounded per passport chain and per day.
 *
 * The counters live in `apps/node`, outside the egress function, because they are state. What the
 * gateway does with them is a fail-closed check: no remaining budget, no message.
 */
export const DEFAULT_SESSION_BUDGET = {
  /** `CohortResult` messages per passport chain. */
  resultsPerPassportChain: 3,
  /** `CohortResult` messages per requester and dataset per day. */
  resultsPerDay: 10,
} as const;

/** What is left, which is whichever of the two counters binds first. */
export function remainingBudget(state: BudgetState): number {
  return Math.min(state.remainingForChain, state.remainingForDay);
}
