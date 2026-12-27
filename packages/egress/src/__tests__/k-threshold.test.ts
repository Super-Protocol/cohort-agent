import { describe, expect, it } from 'vitest';
import { isSuppressed } from '../rules/k-threshold.js';

/**
 * The boundary values of the k rule. These are the tests the Lab C demo patch (ADR-007 decision 7)
 * has to break: the demo branch changes the one line in `k-threshold.ts` and this file is what
 * turns that into a red CI run, which is the documented expectation for that branch.
 */
describe('k-threshold, k = 10', () => {
  it('suppresses 9', () => {
    expect(isSuppressed(9, 10)).toBe(true);
  });

  it('reports 10', () => {
    expect(isSuppressed(10, 10)).toBe(false);
  });

  it('reports 11', () => {
    expect(isSuppressed(11, 10)).toBe(false);
  });

  it('suppresses an empty cohort', () => {
    expect(isSuppressed(0, 10)).toBe(true);
  });

  it('takes k from its caller and not from a default', () => {
    expect(isSuppressed(49, 50)).toBe(true);
    expect(isSuppressed(50, 50)).toBe(false);
  });
});
