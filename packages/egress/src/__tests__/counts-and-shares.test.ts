import { describe, expect, it } from 'vitest';
import { checkCount, normaliseCount } from '../rules/counts.js';
import { checkShare, normaliseShare } from '../rules/shares.js';

const policy = { k: 10, width: 20 };

describe('count normalisation', () => {
  it('suppresses below k and rounds at or above it', () => {
    expect(normaliseCount({ kind: 'count', n: 9 }, policy)).toEqual({ kind: 'suppressed', k: 10 });
    expect(normaliseCount({ kind: 'count', n: 10 }, policy)).toEqual({
      kind: 'range',
      low: 0,
      high: 20,
      width: 20,
    });
    expect(normaliseCount({ kind: 'count', n: 47 }, policy)).toEqual({
      kind: 'range',
      low: 40,
      high: 60,
      width: 20,
    });
  });

  it('passes a value that is already in boundary form through to enforcement', () => {
    const value = { kind: 'range', low: 40, high: 60, width: 20 } as const;
    expect(normaliseCount(value, policy)).toBe(value);
  });
});

describe('count enforcement', () => {
  it('accepts the admitted bucket', () => {
    expect(checkCount({ kind: 'range', low: 40, high: 60, width: 20 }, policy).ok).toBe(true);
  });

  it('accepts a wider bucket than the admitted one', () => {
    expect(checkCount({ kind: 'range', low: 40, high: 80, width: 40 }, policy).ok).toBe(true);
  });

  it('refuses a narrower bucket', () => {
    const result = checkCount({ kind: 'range', low: 45, high: 50, width: 5 }, policy);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.rule).toBe('rounding');
  });

  it('refuses a bucket whose edges do not match its width', () => {
    expect(checkCount({ kind: 'range', low: 40, high: 47, width: 20 }, policy).ok).toBe(false);
  });

  it('refuses a bucket off the grid', () => {
    expect(checkCount({ kind: 'range', low: 45, high: 65, width: 20 }, policy).ok).toBe(false);
  });

  it('refuses a suppression marker naming another k', () => {
    const result = checkCount({ kind: 'suppressed', k: 3 }, policy);
    expect(result.ok === false && result.rule).toBe('k-threshold');
  });

  it('accepts a suppression marker naming the admitted k', () => {
    expect(checkCount({ kind: 'suppressed', k: 10 }, policy).ok).toBe(true);
  });
});

describe('share rules', () => {
  it('turns an exact share into a range', () => {
    const share = normaliseShare({ kind: 'exact', value: 0.12 }, 0.05);
    expect(share.kind).toBe('range');
    expect(checkShare(share, 0.05).ok).toBe(true);
  });

  it('refuses a share narrower than the admitted width', () => {
    expect(checkShare({ kind: 'range', low: 0.12, high: 0.13, width: 0.01 }, 0.05).ok).toBe(false);
  });

  it('refuses a share off the grid', () => {
    expect(checkShare({ kind: 'range', low: 0.12, high: 0.17, width: 0.05 }, 0.05).ok).toBe(false);
  });

  it('refuses a share whose edges do not match its width', () => {
    expect(checkShare({ kind: 'range', low: 0.1, high: 0.3, width: 0.05 }, 0.05).ok).toBe(false);
  });
});
