import type { CountRange, SuppressedCount } from '@cohort-agent/schemas';
import { isSuppressed } from './k-threshold.js';
import { roundCount } from './rounding.js';

/** The pre-boundary form a node may hand the gateway: an exact count that must be bounded. */
export interface ExactCount {
  kind: 'count';
  n: number;
}

export type DraftCount = CountRange | SuppressedCount | ExactCount;

export interface CountPolicy {
  k: number;
  width: number;
}

/** Rule 4: suppress below `k`, otherwise round into a bucket of the admitted width. */
export function normaliseCount(draft: DraftCount, policy: CountPolicy): CountRange | SuppressedCount {
  if (draft.kind === 'count') {
    if (isSuppressed(draft.n, policy.k)) return { kind: 'suppressed', k: policy.k };
    return { kind: 'range', ...roundCount(draft.n, policy.width) };
  }
  return draft;
}

/**
 * Enforcement, applied to the normalised value whatever produced it. A node that assembles a
 * boundary count itself gets the same answer as one that handed over an exact count.
 */
export function checkCount(
  value: CountRange | SuppressedCount,
  policy: CountPolicy,
): { ok: true } | { ok: false; rule: 'k-threshold' | 'rounding'; reason: string } {
  if (value.kind === 'suppressed') {
    if (value.k !== policy.k) {
      return {
        ok: false,
        rule: 'k-threshold',
        reason: `suppression marker names k=${value.k}, the admitted k is ${policy.k}`,
      };
    }
    return { ok: true };
  }

  const { low, high, width } = value;
  if (width < policy.width) {
    return {
      ok: false,
      rule: 'rounding',
      reason: `bucket width ${width} is narrower than the admitted width ${policy.width}`,
    };
  }
  if (high - low !== width) {
    return { ok: false, rule: 'rounding', reason: `bucket ${low}-${high} is not ${width} wide` };
  }
  if (low % width !== 0) {
    return { ok: false, rule: 'rounding', reason: `bucket ${low}-${high} is off the ${width} grid` };
  }
  return { ok: true };
}
