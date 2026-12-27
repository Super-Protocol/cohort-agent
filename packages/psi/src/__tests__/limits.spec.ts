import { describe, expect, it } from 'vitest';

import { PsiError } from '../errors.js';
import { assertSetSizesWithinLimit, DEFAULT_FPR, maxSetSize } from '../limits.js';

/**
 * The boundary SUP-1239 measured: `GCS::Create` computes `n² / fpr` in an `int64_t` and overflows
 * above 96,038 inputs at `fpr = 1e-9`. The guard is asserted at the exact pair of sizes that
 * straddle it, because an off-by-one here is the difference between refusing a session and handing
 * the library an overflow.
 */
describe('the set-size guard', () => {
  it('puts the limit at 96,038 for the default false-positive rate', () => {
    expect(maxSetSize(DEFAULT_FPR)).toBe(96_038);
  });

  it('admits 96,038 and refuses 96,039', () => {
    expect(() => assertSetSizesWithinLimit({ client: 96_038, server: 1 })).not.toThrow();
    expect(() => assertSetSizesWithinLimit({ client: 1, server: 96_038 })).not.toThrow();
    expect(() => assertSetSizesWithinLimit({ client: 96_039, server: 1 })).toThrow(PsiError);
    expect(() => assertSetSizesWithinLimit({ client: 1, server: 96_039 })).toThrow(PsiError);
  });

  it('bounds the larger side, not the sum: two large sets are two separate computations', () => {
    expect(() => assertSetSizesWithinLimit({ client: 96_038, server: 96_038 })).not.toThrow();
  });

  it('names the sizes and the limit, and nothing about the sets', () => {
    try {
      assertSetSizesWithinLimit({ client: 200_000, server: 10 });
      expect.unreachable('the guard admitted a set over the limit');
    } catch (error) {
      expect(error).toBeInstanceOf(PsiError);
      const psi = error as PsiError;
      expect(psi.step).toBe('guard');
      expect(psi.context).toMatchObject({ client: 200_000, server: 10, limit: 96_038 });
      expect(psi.message).toContain('96038');
    }
  });

  it('moves with the false-positive rate it is given', () => {
    // The limit is sqrt(INT64_MAX * fpr): a thousand times the rate is about thirty-one times
    // the size.
    expect(maxSetSize(1e-6)).toBe(3_037_000);
    expect(() => maxSetSize(0)).toThrow(PsiError);
    expect(() => maxSetSize(2)).toThrow(PsiError);
    expect(() => maxSetSize(Number.NaN)).toThrow(PsiError);
  });
});
