import type { ShareRange } from '@cohort-agent/schemas';
import { assertShareWidth, isOnShareGrid, roundShare, sharesEqual } from './rounding.js';

/** The pre-boundary form of a share: an exact fraction that must become a range. */
export interface ExactShare {
  kind: 'exact';
  value: number;
}

export type DraftShare = ShareRange | ExactShare;

/** Rule 5: shares are ranges, never exact. */
export function normaliseShare(draft: DraftShare, width: number): ShareRange {
  if (draft.kind === 'exact') return { kind: 'range', ...roundShare(draft.value, width) };
  return draft;
}

export function checkShare(value: ShareRange, width: number): { ok: true } | { ok: false; reason: string } {
  assertShareWidth(width);
  if (value.width < width && !sharesEqual(value.width, width)) {
    return {
      ok: false,
      reason: `share width ${value.width} is narrower than the admitted ${width}`,
    };
  }
  if (!sharesEqual(value.high - value.low, value.width)) {
    return {
      ok: false,
      reason: `share range ${value.low}-${value.high} is not ${value.width} wide`,
    };
  }
  if (!isOnShareGrid(value.low, value.width) || !isOnShareGrid(value.high, value.width)) {
    return { ok: false, reason: `share range ${value.low}-${value.high} is off the bucket grid` };
  }
  if (value.low < 0 || value.high > 1) {
    return { ok: false, reason: `share range ${value.low}-${value.high} leaves [0, 1]` };
  }
  return { ok: true };
}
