import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CohortResult } from '@cohort-agent/schemas';
import { sharedValidator } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { PharmaAgentService } from '../pharma-agent.service.js';
import { clinicConfig } from './clinic-config.js';
import { PHARMA_BRIEF, repoRoot } from './local-records.js';

/** The boundary spelling of an exchange hash: 64 lower-case hex (`a2a/common.schema.json`). */
const EXCHANGE_HASH = 'a'.repeat(64);

/**
 * Pharma runs the same image as everyone else; what differs is its pack and its
 * brief. The boundary section is borrowed from the Clinic's committed pack
 * because nothing in this service reads it — the brief is the whole input.
 */
const pharma = (overrides: Parameters<typeof clinicConfig>[0] = {}) =>
  new PharmaAgentService(clinicConfig({ studyBriefFile: PHARMA_BRIEF, ...overrides }));

const result = (overrides: Partial<CohortResult> = {}): CohortResult => ({
  messageType: 'CohortResult',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: 'b'.repeat(32),
  cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
  dropoutFactor: [{ criterionId: 'therapy.line', share: { kind: 'range', low: 0.25, high: 0.3, width: 0.05 } }],
  provenance: { policyHash: `sha256/${'C'.repeat(43)}`, receiptSpanIds: ['0123456789abcdef'] },
  ...overrides,
});

describe('the criteria Pharma puts to the Clinic', () => {
  const criteria = pharma().criteriaFor(EXCHANGE_HASH);

  it('validate against the published CohortCriteria schema', () => {
    expect(sharedValidator().validate('CohortCriteria', criteria)).toMatchObject({ valid: true });
  });

  it('are the committed brief, criterion for criterion', () => {
    expect(criteria.purpose).toBe('cohort-feasibility');
    expect(criteria.criteria).toEqual([
      { id: 'dx.primary', op: 'eq', value: 'c50' },
      { id: 'age.band', op: 'in', value: ['45-54', '55-64'] },
      { id: 'therapy.line', op: 'eq', value: 'second' },
    ]);
    expect(criteria.attributeClasses).toEqual(['dx.c50', 'age.band', 'biomarker.x.presence']);
  });

  /**
   * The same brief and the same exchange hash give the same message, byte for
   * byte. It is the half of the determinism claim that belongs to Pharma: no
   * model runs on this side, so there is nothing here that could answer
   * differently on a second take (docs/local-agent.md).
   */
  it('are the same message on a second run', () => {
    expect(pharma().criteriaFor(EXCHANGE_HASH)).toEqual(criteria);
  });

  it('name the organizations the brief is addressed to and the dataset it is about', () => {
    const brief = pharma().brief;
    // The pack says where a peer is and which digests are approved for it; nothing in it says
    // which peer holds the dataset a brief names, so the brief says it (SUP-1248).
    expect(brief.peerOrganizations).toEqual(['clinic']);
    expect(brief.datasetId).toBe('clinic-records');
  });

  /**
   * The exchange the brief becomes. `rawRecords` and `freeText` are not the brief's to set: they
   * are what the two `forbid` policies read, and a requester that could declare them true would be
   * proposing an exchange no boundary in this application permits.
   */
  it('become an exchange proposal with the forbidden context fixed false', () => {
    expect(pharma().proposal()).toEqual({
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
      attributeClasses: ['dx.c50', 'age.band', 'biomarker.x.presence'],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
    });
  });

  /**
   * The committed Pharma pack carries the same brief as the committed file. Two copies that could
   * drift would make the suites assert against one question and the stand ask another.
   */
  it('are the same question in the committed pack as in the committed file', () => {
    const pack = JSON.parse(readFileSync(join(repoRoot, 'policies', 'pharma', 'pack.json'), 'utf8')) as {
      trust: { study?: unknown };
    };
    expect(pack.trust.study).toEqual(JSON.parse(readFileSync(PHARMA_BRIEF, 'utf8')));
  });

  it('come from the signed pack where the pack carries them', () => {
    const fromPack = new PharmaAgentService(
      clinicConfig({ studyBriefFile: null, study: JSON.parse(readFileSync(PHARMA_BRIEF, 'utf8')) }),
    );
    expect(fromPack.hasBrief).toBe(true);
    expect(fromPack.criteriaFor(EXCHANGE_HASH)).toEqual(criteria);
  });

  it('are absent in a deployment that asks nothing', () => {
    const silent = pharma({ studyBriefFile: null });
    expect(silent.hasBrief).toBe(false);
    expect(() => silent.brief).toThrow(/no study brief/);
  });

  it('refuse a brief whose purpose is not in the policy vocabulary', () => {
    const service = pharma();
    Object.assign(service.brief, { purpose: 'marketing' });
    expect(() => service.criteriaFor(EXCHANGE_HASH)).toThrow(/not in the policy vocabulary/);
  });

  it('refuse a brief naming a criterion the vocabulary does not have', () => {
    const service = pharma();
    service.brief.criteria.push({ id: 'smoking.status', op: 'eq', value: 'never' });
    expect(() => service.criteriaFor(EXCHANGE_HASH)).toThrow(/criterion "smoking.status"/);
  });
});

describe('the verdict Pharma takes from a result', () => {
  it('reads a range it can work with as feasible', () => {
    expect(pharma().consume(result())).toEqual({
      studyId: 'sp-demo-01',
      exchangeHash: EXCHANGE_HASH,
      verdict: 'feasible',
      cohortSize: { low: 40, high: 60, width: 20 },
      dropout: [{ criterionId: 'therapy.line', low: 0.25, high: 0.3 }],
      provenance: { policyHash: `sha256/${'C'.repeat(43)}` },
    });
  });

  /**
   * A judgement about the study, not about the sender: a range whose *upper*
   * bound is under the brief's floor cannot hold a usable cohort however the
   * sender rounded it.
   */
  it('reads a range whose upper bound is under the floor as below-target', () => {
    const verdict = pharma().consume(result({ cohortSize: { kind: 'range', low: 0, high: 9, width: 10 } }));
    expect(verdict.verdict).toBe('below-target');
  });

  it('reads a suppressed count as suppressed, and invents no number for it', () => {
    const verdict = pharma().consume(result({ cohortSize: { kind: 'suppressed', k: 10 } }));
    expect(verdict).toMatchObject({ verdict: 'suppressed', suppressedBelow: 10 });
    expect(verdict.cohortSize).toBeUndefined();
  });

  it('carries the PSI provenance when the answer had one', () => {
    const psiResultHash = 'd'.repeat(64);
    const verdict = pharma().consume(
      result({ provenance: { policyHash: `sha256/${'C'.repeat(43)}`, psiResultHash, receiptSpanIds: [] } }),
    );
    expect(verdict.provenance.psiResultHash).toBe(psiResultHash);
  });

  it('refuses to answer at all in a deployment with no brief', () => {
    expect(() => pharma({ studyBriefFile: null }).consume(result())).toThrow(/no study brief/);
  });
});
