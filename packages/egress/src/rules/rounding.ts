/**
 * Rule 4, second half, and the grid rule 5 uses: a count that is reported is reported as a bucket
 * of the admitted width, never as a number. `n = 47, k = 10, width = 20` gives `40-60`
 * (architecture 5.2).
 */

export interface Bucket {
  low: number;
  high: number;
  width: number;
}

/** The bucket of `width` that contains `count`. */
export function roundCount(count: number, width: number): Bucket {
  if (!Number.isInteger(width) || width < 1) {
    throw new RangeError(`rounding width must be a positive integer, got ${width}`);
  }
  const low = Math.floor(count / width) * width;
  return { low, high: low + width, width };
}

/**
 * Share widths must divide 1 so that bucket edges are exact multiples of `1 / width` and the
 * alignment check below needs no tolerance beyond floating-point noise.
 */
export function assertShareWidth(width: number): number {
  const denominator = 1 / width;
  if (!(width > 0) || width > 1 || !Number.isInteger(Math.round(denominator * 1e6) / 1e6)) {
    throw new RangeError(`share rounding width must divide 1, got ${width}`);
  }
  return Math.round(denominator);
}

const SHARE_EPSILON = 1e-9;

/** The share bucket of `width` that contains `share`, with edges on the `1 / width` grid. */
export function roundShare(share: number, width: number): Bucket {
  const denominator = assertShareWidth(width);
  const index = Math.min(Math.floor(share * denominator + SHARE_EPSILON), denominator - 1);
  return { low: index / denominator, high: (index + 1) / denominator, width };
}

/** True when `value` sits on the `1 / width` grid. */
export function isOnShareGrid(value: number, width: number): boolean {
  const denominator = assertShareWidth(width);
  const scaled = value * denominator;
  return Math.abs(scaled - Math.round(scaled)) < SHARE_EPSILON * denominator;
}

export function sharesEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < SHARE_EPSILON;
}
