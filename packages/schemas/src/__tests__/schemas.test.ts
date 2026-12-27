import { describe, expect, it } from 'vitest';
import { MessageValidator, SCHEMA_NAMES, type SchemaName } from '../index.js';
import { cohortCriteria, cohortResult, labRequest, psiRound } from './fixtures.js';

const validator = new MessageValidator();

const FIXTURES: Record<SchemaName, () => unknown> = {
  CohortCriteria: cohortCriteria,
  LabRequest: labRequest,
  PsiRound: psiRound,
  CohortResult: cohortResult,
};

describe('boundary schemas', () => {
  it('advertises exactly the schemas of architecture 5.1', () => {
    expect([...SCHEMA_NAMES]).toEqual(['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult']);
  });

  for (const name of SCHEMA_NAMES) {
    it(`accepts a well-formed ${name}`, () => {
      const result = validator.validate(name, FIXTURES[name]());
      expect(result.valid ? [] : result.errors).toEqual([]);
    });

    it(`rejects an undeclared field on ${name}`, () => {
      const payload = { ...(FIXTURES[name]() as object), patientId: 'p-1' };
      expect(validator.validate(name, payload).valid).toBe(false);
    });

    it(`rejects a ${name} that names another messageType`, () => {
      const payload = { ...(FIXTURES[name]() as object), messageType: 'SomethingElse' };
      expect(validator.validate(name, payload).valid).toBe(false);
    });
  }
});

describe('CohortCriteria negatives', () => {
  it('rejects free text in purpose', () => {
    const payload = { ...cohortCriteria(), purpose: 'patients with advanced lung cancer' };
    expect(validator.validate('CohortCriteria', payload).valid).toBe(false);
  });

  it('rejects an operator outside the closed set', () => {
    const payload = cohortCriteria();
    payload.criteria[0] = { id: 'age', op: 'regex' as never, value: 'x' };
    expect(validator.validate('CohortCriteria', payload).valid).toBe(false);
  });

  it('rejects an empty criteria list', () => {
    expect(validator.validate('CohortCriteria', { ...cohortCriteria(), criteria: [] }).valid).toBe(false);
  });
});

describe('LabRequest negatives', () => {
  it('refuses a PSI run that would reveal the intersection', () => {
    const payload = labRequest();
    payload.psi.revealIntersection = true as never;
    expect(validator.validate('LabRequest', payload).valid).toBe(false);
  });

  it('refuses the library default container', () => {
    const payload = labRequest();
    payload.psi.dataStructure = 'gcs' as never;
    expect(validator.validate('LabRequest', payload).valid).toBe(false);
  });

  it('refuses more than one attribute class', () => {
    const payload = { ...labRequest(), attributeClass: ['lab-result', 'diagnosis'] };
    expect(validator.validate('LabRequest', payload).valid).toBe(false);
  });

  it('refuses a chain deeper than the delegation limit', () => {
    const payload = labRequest();
    payload.passportChain = [
      ...payload.passportChain,
      ...payload.passportChain,
      ...payload.passportChain,
      ...payload.passportChain,
    ];
    expect(validator.validate('LabRequest', payload).valid).toBe(false);
  });
});

describe('PsiRound negatives', () => {
  it('has no place for set sizes', () => {
    const payload = { ...psiRound(), inputSize: 10_000 };
    expect(validator.validate('PsiRound', payload).valid).toBe(false);
  });

  it('refuses a round outside the two-round protocol', () => {
    expect(validator.validate('PsiRound', { ...psiRound(), round: 3 }).valid).toBe(false);
  });

  it('refuses a payload that is not base64', () => {
    expect(validator.validate('PsiRound', { ...psiRound(), payload: 'not base64!' }).valid).toBe(false);
  });
});

describe('CohortResult negatives', () => {
  it('has no place for an exact count', () => {
    const payload = { ...cohortResult(), cohortSize: { kind: 'count', n: 47 } };
    expect(validator.validate('CohortResult', payload).valid).toBe(false);
  });

  it('has no place for an exact share', () => {
    const payload = cohortResult();
    payload.dropoutFactor = [{ criterionId: 'age', share: { kind: 'exact', value: 0.12 } as never }];
    expect(validator.validate('CohortResult', payload).valid).toBe(false);
  });

  it('accepts a suppression marker', () => {
    const payload = { ...cohortResult(), cohortSize: { kind: 'suppressed' as const, k: 10 } };
    expect(validator.validate('CohortResult', payload).valid).toBe(true);
  });

  it('refuses a share outside [0, 1]', () => {
    const payload = cohortResult();
    payload.dropoutFactor = [{ criterionId: 'age', share: { kind: 'range', low: 0.95, high: 1.05, width: 0.1 } }];
    expect(validator.validate('CohortResult', payload).valid).toBe(false);
  });

  it('requires provenance to name the policy that decided', () => {
    const payload = cohortResult();
    const { policyHash: _dropped, ...provenance } = payload.provenance;
    expect(validator.validate('CohortResult', { ...payload, provenance }).valid).toBe(false);
  });
});

describe('inbound identification', () => {
  it('identifies a payload by its own messageType', () => {
    const result = validator.validateInbound(cohortResult());
    expect(result.valid && result.name).toBe('CohortResult');
  });

  it('drops a payload that names no advertised schema', () => {
    const result = validator.validateInbound({ messageType: 'FreeText', text: 'hello' });
    expect(result.valid).toBe(false);
  });

  it('drops a payload with no messageType rather than trying every schema', () => {
    const { messageType: _dropped, ...rest } = cohortResult();
    expect(validator.validateInbound(rest).valid).toBe(false);
  });
});
