import { describe, expect, it } from 'vitest';
import { assertShareWidth, isOnShareGrid, roundCount, roundShare } from '../rules/rounding.js';

describe('count rounding', () => {
  it('rounds the worked example of architecture 5.2', () => {
    expect(roundCount(47, 20)).toEqual({ low: 40, high: 60, width: 20 });
  });

  it('puts a bucket edge in the bucket it opens', () => {
    expect(roundCount(40, 20)).toEqual({ low: 40, high: 60, width: 20 });
    expect(roundCount(59, 20)).toEqual({ low: 40, high: 60, width: 20 });
    expect(roundCount(60, 20)).toEqual({ low: 60, high: 80, width: 20 });
  });

  it('refuses a width that is not a positive integer', () => {
    expect(() => roundCount(47, 0)).toThrow(RangeError);
    expect(() => roundCount(47, 2.5)).toThrow(RangeError);
  });
});

describe('share rounding', () => {
  it('rounds onto the bucket grid', () => {
    const bucket = roundShare(0.12, 0.05);
    expect(bucket.low).toBeCloseTo(0.1, 12);
    expect(bucket.high).toBeCloseTo(0.15, 12);
    expect(bucket.width).toBe(0.05);
  });

  it('keeps the last bucket inside [0, 1]', () => {
    const bucket = roundShare(1, 0.05);
    expect(bucket.high).toBeCloseTo(1, 12);
    expect(bucket.low).toBeCloseTo(0.95, 12);
  });

  it('accepts only widths that divide 1', () => {
    expect(assertShareWidth(0.05)).toBe(20);
    expect(assertShareWidth(0.25)).toBe(4);
    expect(() => assertShareWidth(0.3)).toThrow(RangeError);
    expect(() => assertShareWidth(0)).toThrow(RangeError);
    expect(() => assertShareWidth(1.5)).toThrow(RangeError);
  });

  it('recognises grid points through floating-point noise', () => {
    expect(isOnShareGrid(0.15, 0.05)).toBe(true);
    expect(isOnShareGrid(0.125, 0.05)).toBe(false);
  });
});
