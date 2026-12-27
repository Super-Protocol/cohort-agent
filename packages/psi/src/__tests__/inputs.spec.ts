import { describe, expect, it } from 'vitest';

import { PsiError } from '../errors.js';
import { checkInputs, inputSizeBucket } from '../inputs.js';
import { identifierSet } from './identifiers.js';

describe('what a party accepts as input', () => {
  it('accepts hashed identifiers, and answers with a copy of them', () => {
    const inputs = identifierSet(5);
    const checked = checkInputs(inputs, 'client');
    expect(checked).toEqual(inputs);
    // A party holds its inputs until round 1, so handing back the caller's own array would let a
    // later mutation put back exactly what this check refused.
    expect(checked).not.toBe(inputs);
  });

  it('refuses a raw record number, which is the mistake the check exists for', () => {
    expect(() => checkInputs(['MRN-12345'], 'client')).toThrow(/not a sha-256 hex digest/);
  });

  it('refuses an upper-case digest, so one set cannot miss matches the other makes', () => {
    expect(() => checkInputs([identifierSet(1)[0]?.toUpperCase() ?? ''], 'server')).toThrow(PsiError);
  });

  it('never repeats the offending value in the error', () => {
    try {
      checkInputs(['patient-smith-john-1961'], 'client');
      expect.unreachable('a raw identifier was accepted');
    } catch (error) {
      expect((error as PsiError).message).not.toContain('smith');
      expect(JSON.stringify((error as PsiError).context)).not.toContain('smith');
    }
  });

  it('refuses duplicates rather than deduplicating them', () => {
    const [one] = identifierSet(1);
    expect(() => checkInputs([one ?? '', one ?? ''], 'client')).toThrow(/not distinct/);
  });

  it('refuses an empty set', () => {
    expect(() => checkInputs([], 'server')).toThrow(/no identifiers/);
  });
});

describe('the input-size bucket a receipt carries', () => {
  it('reports the decade and not the size', () => {
    expect(inputSizeBucket(0)).toBe('0');
    expect(inputSizeBucket(1)).toBe('1-10');
    expect(inputSizeBucket(10)).toBe('1-10');
    expect(inputSizeBucket(11)).toBe('11-100');
    expect(inputSizeBucket(1_000)).toBe('101-1000');
    expect(inputSizeBucket(1_001)).toBe('1001-10000');
    expect(inputSizeBucket(100_000)).toBe('10001-100000');
    expect(inputSizeBucket(100_001)).toBe('100001+');
  });

  it('refuses something that is not a size', () => {
    expect(() => inputSizeBucket(-1)).toThrow(PsiError);
    expect(() => inputSizeBucket(1.5)).toThrow(PsiError);
  });
});
