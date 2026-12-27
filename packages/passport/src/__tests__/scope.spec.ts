import type { ExchangeContext, PassportClaims, PassportScope } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { narrowedFor } from '../issue.js';
import { isEmptyScope, narrowingViolations, normaliseScope, requestViolations, scopeHash } from '../scope.js';
import { scope } from './fixtures.js';

/**
 * The narrowing rule itself (ADR-005 item 3), with no crypto in the way.
 *
 * Each case moves exactly one bound in exactly one direction, because that is the claim: scope
 * only narrows. The chain tests then show the rule being enforced by an issuer and re-checked
 * by a receiver, which is where it has to hold.
 */
describe('narrowing, bound by bound', () => {
  const parent = scope();

  it('accepts a child that is the parent unchanged, which hands on no more than it holds', () => {
    expect(narrowingViolations(parent, { ...parent })).toEqual([]);
  });

  it.each<[string, Partial<PassportScope>]>([
    ['a dropped attribute class', { attributeClasses: ['age.band'] }],
    ['a dropped output kind', { outputKinds: ['range'] }],
    ['a raised floor', { kMin: 25 }],
    ['a lowered ceiling', { kMax: 15 }],
    ['a raised rounding width', { roundingWidthMin: 50 }],
    ['an earlier expiry', { notAfter: new Date(Date.parse(parent.notAfter) - 60_000).toISOString() }],
  ])('accepts %s', (_label, override) => {
    expect(narrowingViolations(parent, { ...parent, ...override })).toEqual([]);
  });

  it.each<[string, Partial<PassportScope>, string]>([
    [
      'an added attribute class',
      { attributeClasses: [...parent.attributeClasses, 'lab-a.assay.result'] },
      'attribute-classes-subset',
    ],
    ['an added output kind', { outputKinds: [...parent.outputKinds, 'psi-cardinality'] }, 'output-kinds-subset'],
    ['a lowered floor', { kMin: 5 }, 'k-floor-rises'],
    ['a raised ceiling', { kMax: 50 }, 'k-ceiling-falls'],
    ['a lowered rounding width', { roundingWidthMin: 5 }, 'rounding-width-rises'],
    ['a later expiry', { notAfter: new Date(Date.parse(parent.notAfter) + 60_000).toISOString() }, 'not-after-earlier'],
  ])('refuses %s, and names the rule', (_label, override, rule) => {
    const violations = narrowingViolations(parent, { ...parent, ...override });
    expect(violations.map((violation) => violation.rule)).toEqual([rule]);
    expect(violations[0]?.detail).not.toBe('');
  });

  it('reports every bound that widened, not only the first', () => {
    const widened = { ...parent, kMax: 50, kMin: 1, roundingWidthMin: 0 };
    expect(narrowingViolations(parent, widened).map((violation) => violation.rule)).toEqual([
      'k-floor-rises',
      'k-ceiling-falls',
      'rounding-width-rises',
    ]);
  });

  it('calls a scope whose floor is above its ceiling empty', () => {
    expect(isEmptyScope({ ...parent, kMin: 30, kMax: 20 })).toBe(true);
    expect(isEmptyScope(parent)).toBe(false);
  });
});

describe('the canonical form of a scope', () => {
  it('sorts and de-duplicates its sets, so two issuers that agree hash the same', async () => {
    const unordered = scope({ attributeClasses: ['dx.c50', 'age.band', 'dx.c50', 'biomarker.x.presence'] });
    const ordered = scope({ attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'] });
    expect(normaliseScope(unordered).attributeClasses).toEqual(['age.band', 'biomarker.x.presence', 'dx.c50']);
    expect(await scopeHash(unordered)).toBe(await scopeHash(ordered));
  });

  it('moves the hash when a bound moves', async () => {
    expect(await scopeHash(scope())).not.toBe(await scopeHash(scope({ kMax: 19 })));
  });
});

describe('the scope a delegation starts from', () => {
  it('intersects the parent with what this leg actually asks for', () => {
    const child = narrowedFor(scope(), {
      attributeClasses: ['biomarker.x.presence'],
      outputKind: 'range',
      roundingWidth: 50,
    });
    expect(child.attributeClasses).toEqual(['biomarker.x.presence']);
    expect(child.outputKinds).toEqual(['range']);
    expect(child.roundingWidthMin).toBe(50);
    expect(narrowingViolations(scope(), child)).toEqual([]);
  });

  it('leaves an empty set when the leg asks about a class the parent does not carry', () => {
    // Which the published schema then refuses, so a widening cannot be reached by delegating.
    const child = narrowedFor(scope(), {
      attributeClasses: ['lab-a.assay.result'],
      outputKind: 'range',
      roundingWidth: 20,
    });
    expect(child.attributeClasses).toEqual([]);
  });
});

describe('an exchange request against the passport presented with it', () => {
  const leaf = {
    task: { id: '0123456789abcdef', purpose: 'cohort-feasibility', depth: 1 },
    scope: scope(),
  } as PassportClaims;

  const context = (overrides: Partial<ExchangeContext> = {}): ExchangeContext =>
    ({
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
      attributeClasses: ['dx.c50', 'age.band'],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
      passportDepth: 1,
      passportKMin: 10,
      passportKMax: 20,
      ...overrides,
    }) as ExchangeContext;

  it('accepts a request inside the scope', () => {
    expect(requestViolations(leaf, context())).toEqual([]);
  });

  it.each([
    ['a ceiling the passport does not grant', { passportKMax: 50 }],
    ['a floor the passport does not grant', { passportKMin: 0 }],
    ['a depth the passport is not at', { passportDepth: 0 }],
    ['a purpose the passport was not issued for', { purpose: 'cohort-refinement' as const }],
    ['an attribute class outside the scope', { attributeClasses: ['lab-a.assay.result'] }],
    ['an output kind outside the scope', { outputKind: 'psi-cardinality' as const }],
    ['a rounding width below the scope floor', { roundingWidth: 5 }],
  ])('refuses %s', (_label, override) => {
    // This is what makes `within-passport-ceiling` a policy about a verified passport rather
    // than about three numbers the requester wrote down (architecture 4.2).
    expect(requestViolations(leaf, context(override))).not.toEqual([]);
  });
});
