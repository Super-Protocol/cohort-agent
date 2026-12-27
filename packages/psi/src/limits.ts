import { PsiError } from './errors.js';

/**
 * The set-size guard (architecture 5.4, "Guard").
 *
 * `GCS::Create` in `@openmined/psi.js` 2.0.6 computes its hash range as `n² / fpr` in an
 * `int64_t` and overflows above 96,038 inputs at `fpr = 1e-9` (measured, SUP-1239). This package
 * never asks for GCS — it uses `DataStructure::Raw`, which has no false-positive rate and no such
 * arithmetic — so the guard is defence in depth: it holds whatever a future caller or a swapped
 * binding does with the container, and it refuses *before* the library is called, because above
 * the limit the library's behaviour is an overflow rather than an error.
 */

/** The library's `fpr` argument. Ignored by `Raw`, and the guard's only parameter. */
export const DEFAULT_FPR = 1e-9;

/** `INT64_MAX`, the type `GCS::Create` overflows. */
export const INT64_MAX = 9_223_372_036_854_775_807n;

/**
 * The largest set size either side may bring: `floor(sqrt(INT64_MAX × fpr))`.
 *
 * At the default `fpr` this is 96,038 — the exact boundary SUP-1239 measured the overflow at.
 */
export function maxSetSize(fpr: number = DEFAULT_FPR): number {
  if (!Number.isFinite(fpr) || fpr <= 0 || fpr > 1) {
    throw new PsiError('guard', 'fpr must be a probability in (0, 1]', { context: { fpr } });
  }
  return Math.floor(Math.sqrt(Number(INT64_MAX) * fpr));
}

export interface SetSizes {
  readonly client: number;
  readonly server: number;
}

/**
 * Refuse a session whose larger side is over the limit. `max(nClient, nServer)` and not the sum:
 * the overflow is in a per-side computation, and a session is as dangerous as its larger side.
 */
export function assertSetSizesWithinLimit(sizes: SetSizes, fpr: number = DEFAULT_FPR): void {
  const limit = maxSetSize(fpr);
  const largest = Math.max(sizes.client, sizes.server);
  if (largest > limit) {
    throw new PsiError(
      'guard',
      `a set of ${largest} is over the ${limit} this library handles at fpr ${fpr}; ` +
        'above it GCS::Create overflows int64_t instead of failing (SUP-1239)',
      { context: { client: sizes.client, server: sizes.server, limit, fpr } },
    );
  }
}
