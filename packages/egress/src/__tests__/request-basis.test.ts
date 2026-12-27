import { describe, expect, it } from 'vitest';
import { checkRequestBasis } from '../rules/request-basis.js';
import { BUDGET, COHORT_HANDLE, criteria, labRequest, NOW, PASSPORT, session } from './fixtures.js';

const result = () => ({
  messageType: 'CohortResult' as const,
  exchangeHash: 'a'.repeat(64),
  cohortHandle: COHORT_HANDLE,
  cohortSize: { kind: 'range' as const, low: 40, high: 60, width: 20 },
  dropoutFactor: [],
  provenance: { policyHash: 'c'.repeat(64), receiptSpanIds: ['0123456789abcdef'] },
});

describe('request basis', () => {
  it('accepts a message that names the admitted exchange', () => {
    expect(
      checkRequestBasis({
        schema: 'CohortCriteria',
        payload: criteria(),
        session: session(),
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('rejects a payload that disagrees with the declared schema', () => {
    const check = checkRequestBasis({
      schema: 'LabRequest',
      payload: criteria(),
      session: session(),
      now: NOW,
    });
    expect(check.ok).toBe(false);
  });

  it('rejects a message naming another exchange', () => {
    const payload = { ...criteria(), exchangeHash: 'f'.repeat(64) };
    const check = checkRequestBasis({
      schema: 'CohortCriteria',
      payload,
      session: session(),
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('exchangeHash');
  });

  it('rejects a message naming another cohort handle', () => {
    const payload = { ...labRequest(), cohortHandle: 'e'.repeat(32) };
    const check = checkRequestBasis({ schema: 'LabRequest', payload, session: session(), now: NOW });
    expect(check.ok === false && check.reason).toContain('cohortHandle');
  });

  it('rejects a message after the passport has expired', () => {
    const check = checkRequestBasis({
      schema: 'CohortCriteria',
      payload: criteria(),
      session: session(),
      now: Date.parse('2026-12-27T12:11:00Z'),
    });
    expect(check.ok === false && check.reason).toContain('expired');
  });

  it('rejects an attribute class outside the admitted scope', () => {
    const payload = { ...criteria(), attributeClasses: ['genomics'] };
    const check = checkRequestBasis({
      schema: 'CohortCriteria',
      payload,
      session: session(),
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('outside the admitted scope');
  });

  it('rejects an output kind outside the admitted scope', () => {
    const narrowed = session();
    narrowed.scope = { ...narrowed.scope, outputKinds: ['psi-cardinality'] };
    const check = checkRequestBasis({
      schema: 'CohortCriteria',
      payload: criteria(),
      session: narrowed,
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('outputKind');
  });

  it('rejects a passport chain that is not the admitted one', () => {
    const payload = { ...labRequest(), passportChain: [`${PASSPORT.slice(0, -4)}zzzz`] };
    const check = checkRequestBasis({ schema: 'LabRequest', payload, session: session(), now: NOW });
    expect(check.ok === false && check.reason).toContain('passport chain');
  });

  it('rejects a result whose provenance names another policy', () => {
    const payload = {
      ...result(),
      provenance: { ...result().provenance, policyHash: 'e'.repeat(64) },
    };
    const check = checkRequestBasis({
      schema: 'CohortResult',
      payload,
      session: session(),
      budget: BUDGET,
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('policy');
  });

  it('rejects a result with no budget presented at all', () => {
    const check = checkRequestBasis({
      schema: 'CohortResult',
      payload: result(),
      session: session(),
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('budget');
  });

  it('rejects a result once the chain budget is spent', () => {
    const check = checkRequestBasis({
      schema: 'CohortResult',
      payload: result(),
      session: session(),
      budget: { remainingForChain: 0, remainingForDay: 7 },
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('exhausted');
  });

  it('rejects a result once the daily budget is spent', () => {
    const check = checkRequestBasis({
      schema: 'CohortResult',
      payload: result(),
      session: session(),
      budget: { remainingForChain: 2, remainingForDay: 0 },
      now: NOW,
    });
    expect(check.ok === false && check.reason).toContain('exhausted');
  });
});
