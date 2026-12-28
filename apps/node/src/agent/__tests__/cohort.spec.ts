import type { CohortCriteria } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { assembleAssessment, countBand, satisfies } from '../cohort.js';
import type { NoteFinding } from '../contracts.js';

const EXCHANGE_HASH = `sha256/${'A'.repeat(43)}`;

/** Architecture 5.2 rule 2, the one shape a string may have on the boundary. */
const TOKEN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

/** Every string *value* in a document, with the path it sits at. Keys are not values. */
function walkStrings(value: unknown, visit: (path: string, value: string) => void, path = ''): void {
  if (typeof value === 'string') {
    visit(path, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walkStrings(item, visit, `${path}[${index}]`);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walkStrings(item, visit, `${path}.${key}`);
  }
}

const criteria = (overrides: Partial<CohortCriteria> = {}): CohortCriteria => ({
  messageType: 'CohortCriteria',
  exchangeHash: EXCHANGE_HASH,
  purpose: 'cohort-feasibility',
  outputKind: 'range',
  attributeClasses: ['dx.c50', 'age.band', 'biomarker.x.presence'],
  criteria: [
    { id: 'dx.primary', op: 'eq', value: 'c50' },
    { id: 'age.band', op: 'in', value: ['45-54', '55-64'] },
    { id: 'therapy.line', op: 'eq', value: 'second' },
  ],
  ...overrides,
});

const finding = (
  noteId: string,
  values: Record<string, string | null>,
  present: string[] = [],
  /** Numbers the note states, for the criteria this build derives (SUP-1280). */
  facts: Record<string, number | null> = {},
): NoteFinding => ({
  noteId,
  values: Object.entries(values).map(([criterionId, value]) => ({ criterionId, value })),
  facts: Object.entries(facts).map(([fact, value]) => ({ fact, value })),
  attributeClassesPresent: present,
});

describe('satisfies', () => {
  const eq = { id: 'dx.primary', op: 'eq' as const, value: 'c50' };

  it('accepts a vocabulary member that equals the criterion', () => {
    expect(satisfies(eq, finding('CLN-0001', { 'dx.primary': 'c50' }))).toBe(true);
    expect(satisfies(eq, finding('CLN-0001', { 'dx.primary': 'c34' }))).toBe(false);
  });

  /**
   * "The note does not state it" is not "the note states something else": a null
   * never satisfies a criterion, so a note the model could not read is never
   * counted into a cohort.
   */
  it('never lets an unstated value satisfy anything', () => {
    expect(satisfies(eq, finding('CLN-0001', { 'dx.primary': null }))).toBe(false);
    expect(satisfies(eq, finding('CLN-0001', {}))).toBe(false);
  });

  it('refuses a value outside the criterion’s closed domain', () => {
    expect(satisfies(eq, finding('CLN-0001', { 'dx.primary': 'c99' }))).toBe(false);
  });

  it('reads `in` against the list that was asked for', () => {
    const op = { id: 'therapy.line', op: 'in' as const, value: ['second', 'third'] };
    expect(satisfies(op, finding('CLN-0001', { 'therapy.line': 'third' }))).toBe(true);
    expect(satisfies(op, finding('CLN-0001', { 'therapy.line': 'first' }))).toBe(false);
  });

  /**
   * The defect SUP-1280 exists for, as the arithmetic that replaces it.
   *
   * Asked for `age.band` directly, the live model matched an age to the nearest band *label*: 40
   * and 43 came back `45-54` (nearer 45 than 35), 51 came back `55-64` (nearer 55 than 45), and
   * 49 and 55 happened to be nearest their own label and came out right. These are those five
   * notes, with the band computed from the age the note states — every one of them correct,
   * including the three the model got wrong.
   */
  describe('a derived criterion', () => {
    const band = { id: 'age.band', op: 'in' as const, value: ['45-54', '55-64'] };
    const aged = (age: number | null) => finding('CLN-0001', {}, [], { age });

    it('maps an age to the band whose range covers it, not to the nearest label', () => {
      // CLN-0004 (40) and CLN-0009 (43): the corpus says 35-44, the model said 45-54.
      expect(satisfies(band, aged(40))).toBe(false);
      expect(satisfies(band, aged(43))).toBe(false);
      // CLN-0006 (51): the corpus says 45-54, the model said 55-64 — which the criterion also
      // admits, so this one was counted into the cohort for the wrong reason.
      expect(satisfies(band, aged(51))).toBe(true);
      // CLN-0001 (49) and CLN-0005 (55): right either way.
      expect(satisfies(band, aged(49))).toBe(true);
      expect(satisfies(band, aged(55))).toBe(true);
    });

    it('is satisfied by nothing when the note states no number', () => {
      expect(satisfies(band, aged(null))).toBe(false);
      expect(satisfies(band, finding('CLN-0001', {}))).toBe(false);
    });

    it('derives nothing from a number no band covers', () => {
      expect(satisfies(band, aged(28))).toBe(false);
      expect(satisfies(band, aged(80))).toBe(false);
      expect(satisfies({ ...band, value: ['35-44', '45-54', '55-64', '65-74'] }, aged(28))).toBe(false);
    });

    /**
     * The point of deriving it: the model's own bucketing is not consulted even when it offers
     * one. A band in `values` is an answer to a question this build stopped asking.
     */
    it('ignores a band the model volunteered in place of the number', () => {
      expect(satisfies(band, finding('CLN-0001', { 'age.band': '45-54' }))).toBe(false);
      expect(satisfies(band, finding('CLN-0001', { 'age.band': '45-54' }, [], { age: 40 }))).toBe(false);
    });
  });

  it('compares numerically only where the extracted value is a number', () => {
    const between = { id: 'ecog', op: 'between' as const, value: { low: 0, high: 1 } };
    expect(satisfies(between, finding('CLN-0001', { ecog: '1' }))).toBe(true);
    expect(satisfies(between, finding('CLN-0001', { ecog: '2' }))).toBe(false);
    expect(satisfies(between, finding('CLN-0001', { ecog: 'moderate' }))).toBe(false);
  });
});

describe('assembleAssessment', () => {
  /**
   * The storyboard's funnel, with the shape the committed corpus has: three
   * notes in, one of them matching everything, and the criterion that removes
   * the most is the therapy line.
   */
  const findings: NoteFinding[] = [
    finding('CLN-0001', { 'dx.primary': 'c50', 'therapy.line': 'second' }, ['dx.c50', 'age.band'], { age: 60 }),
    finding('CLN-0002', { 'dx.primary': 'c50', 'therapy.line': 'first' }, ['dx.c50', 'age.band'], { age: 60 }),
    finding('CLN-0003', { 'dx.primary': 'c34', 'therapy.line': 'second' }, ['age.band'], { age: 50 }),
  ];

  const assess = (probeMatches: Map<string, readonly string[]> = new Map()) =>
    assembleAssessment({
      datasetId: 'clinic-records',
      exchangeHash: EXCHANGE_HASH,
      criteria: criteria(),
      notesConsidered: 3,
      notesReadIds: ['CLN-0001', 'CLN-0002', 'CLN-0003'],
      notesRefused: 0,
      truncated: false,
      findings,
      probeMatches,
    });

  it('counts the notes that satisfy every criterion', () => {
    expect(assess().matchingCount).toBe(1);
  });

  it('reports what each criterion removed, of those still standing', () => {
    expect(assess().dropout).toEqual([
      { criterionId: 'dx.primary', share: 1 / 3 },
      { criterionId: 'age.band', share: 0 },
      { criterionId: 'therapy.line', share: 1 / 2 },
    ]);
  });

  /**
   * The hinge of the scene: nothing reported `biomarker.x.presence` and the
   * corpus-wide probe found it nowhere either, so the decision is that a
   * laboratory is needed — and the class it names is the one that is missing.
   */
  it('decides a laboratory is needed for a class nothing reports', () => {
    const assessment = assess(
      new Map([
        ['dx.c50', ['CLN-0001', 'CLN-0002']],
        ['age.band', ['CLN-0001', 'CLN-0002', 'CLN-0003']],
        ['biomarker.x.presence', []],
      ]),
    );
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.labRequest).toEqual({ attributeClass: 'biomarker.x.presence' });
  });

  /**
   * A probe hit on a note the reading never looked at does settle the class: the
   * narrowing skipped that note, so nobody has an opinion about its content and
   * "this dataset does not record it" would be a claim about notes that were not
   * read.
   */
  it('treats a probe hit on an unread note as coverage', () => {
    const assessment = assess(new Map([['biomarker.x.presence', ['CLN-0400']]]));
    expect(assessment.missingAttributeClasses).toEqual([]);
    expect(assessment.decision).toBe('answerable');
    expect(assessment.labRequest).toBeUndefined();
  });

  /**
   * A probe hit on a note that *was* read does not. A probe is a substring search
   * and cannot tell a report from its negation — a discharge summary saying "no
   * specialist receptor assays were requested" matches a probe for one — so where
   * the reading has an answer, the reading decides.
   */
  it('does not let a probe overrule the reading of a note that was read', () => {
    const assessment = assess(new Map([['biomarker.x.presence', ['CLN-0001', 'CLN-0002', 'CLN-0003']]]));
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expect(assessment.decision).toBe('needs-lab');
  });

  /**
   * One note in a hundred is a reading error, not a column in the records (SUP-1278).
   *
   * Against the live Router a single note of 120 claiming `biomarker.x.presence` present was enough
   * to turn `needs-lab` into `answerable`, and the decision flapped across identical runs. Coverage
   * is a question about the dataset, so it takes a share of the notes read.
   */
  it('does not let one note in a large read decide that a class is recorded', () => {
    const many = Array.from({ length: 120 }, (_unused, index) => {
      const noteId = `CLN-${String(index + 1).padStart(4, '0')}`;
      return finding(
        noteId,
        { 'dx.primary': 'c50', 'therapy.line': 'second' },
        [
          'dx.c50',
          'age.band',
          // One note of the hundred and twenty claims it.
          ...(index === 7 ? ['biomarker.x.presence'] : []),
        ],
        { age: 60 },
      );
    });
    const assessment = assembleAssessment({
      datasetId: 'clinic-records',
      exchangeHash: EXCHANGE_HASH,
      criteria: criteria(),
      notesConsidered: 120,
      notesReadIds: many.map((entry) => entry.noteId),
      notesRefused: 0,
      truncated: false,
      findings: many,
      probeMatches: new Map(),
    });

    expect(assessment.coverage).toContainEqual({
      attributeClass: 'biomarker.x.presence',
      notesReporting: 1,
      covered: false,
    });
    expect(assessment.decision).toBe('needs-lab');
    // And the classes the notes really do record are unaffected.
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
  });

  /** Six of 120 is five per cent, which is the dataset recording it. */
  it('treats a class a twentieth of the notes report as recorded', () => {
    const many = Array.from({ length: 120 }, (_unused, index) => {
      const noteId = `CLN-${String(index + 1).padStart(4, '0')}`;
      return finding(
        noteId,
        { 'dx.primary': 'c50', 'therapy.line': 'second' },
        ['dx.c50', 'age.band', ...(index < 6 ? ['biomarker.x.presence'] : [])],
        { age: 60 },
      );
    });
    const assessment = assembleAssessment({
      datasetId: 'clinic-records',
      exchangeHash: EXCHANGE_HASH,
      criteria: criteria(),
      notesConsidered: 120,
      notesReadIds: many.map((entry) => entry.noteId),
      notesRefused: 0,
      truncated: false,
      findings: many,
      probeMatches: new Map(),
    });
    expect(assessment.missingAttributeClasses).toEqual([]);
    expect(assessment.decision).toBe('answerable');
  });

  it('is not-answerable when nothing could be read', () => {
    const assessment = assembleAssessment({
      datasetId: 'clinic-records',
      exchangeHash: EXCHANGE_HASH,
      criteria: criteria(),
      notesConsidered: 120,
      notesReadIds: [],
      notesRefused: 120,
      truncated: false,
      findings: [],
      probeMatches: new Map(),
    });
    expect(assessment.decision).toBe('not-answerable');
    expect(assessment.matchingCount).toBe(0);
  });

  /**
   * The structural half of "the agent's reasoning never reaches the gateway": an
   * assessment has no field prose could sit in, so there is nothing in it for a
   * later step to put on the boundary by mistake. Asserted over the values rather
   * than claimed in a comment — a field added later with a `summary: string` in it
   * breaks this.
   */
  it('carries no string that is not a boundary token', () => {
    const assessment = assess(new Map([['biomarker.x.presence', []]]));
    const offending: string[] = [];
    walkStrings(assessment, (path, value) => {
      if (value === assessment.exchangeHash) return;
      if (!TOKEN.test(value)) offending.push(`${path}: ${value}`);
    });
    expect(offending).toEqual([]);
  });
});

/**
 * The receipt may not carry the count, and it may not carry a range narrower than
 * the bucket that crossed either — the admitted width is not known at this point
 * in the run, so the span records only what is true under any of them.
 */
describe('countBand', () => {
  it('says whether the cohort cleared the floor, and nothing more', () => {
    expect(countBand(47, 10)).toBe('at-or-above-k');
    expect(countBand(10, 10)).toBe('at-or-above-k');
    expect(countBand(9, 10)).toBe('below-k');
  });
});
