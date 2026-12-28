import { SPAN } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { ClinicAgentService, fallbackPlan } from '../clinic-agent.service.js';
import type { CohortAssessment } from '../contracts.js';
import type { ModelPort } from '../model/model.port.js';
import type { CandidateResult, NoteResult, RecordsPort, SearchResult } from '../records.client.js';
import { clinicConfig } from './clinic-config.js';
import { committedCriteria } from './criteria.js';
import { DeterministicModel, ScriptedModel } from './deterministic-model.js';
import { EmptyRecords, LocalRecords, subsetDataset } from './local-records.js';

function agentOver(model: ModelPort, records: RecordsPort): { agent: ClinicAgentService; receipts: RecordingReceipts } {
  const receipts = new RecordingReceipts();
  return {
    agent: new ClinicAgentService(clinicConfig(), receipts, model, records),
    receipts,
  };
}

describe('the Clinic’s local agent over the committed corpus', () => {
  let assessment: CohortAssessment;
  let receipts: RecordingReceipts;
  let model: DeterministicModel;
  let records: LocalRecords;

  beforeAll(async () => {
    model = new DeterministicModel();
    records = new LocalRecords();
    const wired = agentOver(model, records);
    receipts = wired.receipts;
    assessment = await wired.agent.assess(committedCriteria());
  });

  it('reads every note of the dataset and says so', () => {
    expect(assessment.notesConsidered).toBe(120);
    expect(assessment.notesRead).toBe(120);
    expect(assessment.notesRefused).toBe(0);
  });

  /**
   * A corpus that fits one tool answer is read whole, and the plan's narrowing does not apply
   * (SUP-1280).
   *
   * Narrowing bounds how much is read over a corpus larger than an answer can carry. Where there
   * is nothing to bound it only decides *which* notes are read, with terms the model chose — and
   * against the live Router the same corpus and the same criteria read 83 notes on one run and
   * 120 on the next, which moved the cohort on screen between takes. The probes still carry their
   * own terms: a probe is a question about the whole corpus, not a narrowing.
   */
  it('reads the corpus whole rather than narrowing what it can read entirely', () => {
    const narrowing = records.calls.filter((call) => call.tool === 'list_cohort_candidates');
    expect(narrowing).toHaveLength(4);
    expect(narrowing.at(-1)?.argument).toEqual([]);
    for (const probe of narrowing.slice(0, 3)) expect(probe.argument).not.toEqual([]);
    expect(assessment.notesRead).toBe(assessment.notesConsidered);
  });

  /**
   * The model is asked for the age, never for the band (SUP-1280).
   *
   * Over thirty live readings `age.band` was the only criterion the model got wrong, and it got it
   * wrong the same way every time: it matched the age to the nearest band *label* rather than to
   * the band's range. The prompt now asks for the number the note states and prints no band at
   * all, which is what makes the bucketing this node's arithmetic rather than the model's reading.
   */
  it('asks the model for the number behind a derived criterion, and never for the band', () => {
    const extractions = model.prompts.filter((prompt) => prompt.system.startsWith('You read'));
    // One per note: how much goes in one prompt is the node's decision, and one note per call is
    // what reads this corpus exactly (`EXTRACTION_BATCH`).
    expect(extractions).toHaveLength(120);
    for (const prompt of extractions) {
      expect(prompt.user).toContain('criterionId must be exactly one of: dx.primary, therapy.line');
      expect(prompt.user).toContain('fact must be exactly one of: age');
      // Not a band anywhere: not as a criterion id, not as a value list, not as a gloss.
      expect(prompt.user).not.toMatch(/age\.band:|35-44|45-54|55-64|65-74/);
    }
  });

  /**
   * The number the storyboard shows. It is the corpus's own funnel
   * (data/synthetic/README.md: 120 → 79 → 63 → 47) arrived at through the real
   * agent: the real MCP tool functions, the real narrowing, the real counting.
   */
  it('counts the 47 notes that satisfy all three criteria', () => {
    expect(assessment.matchingCount).toBe(47);
  });

  it('reports the therapy line as the criterion that drops the most', () => {
    const shares = Object.fromEntries(assessment.dropout.map((entry) => [entry.criterionId, entry.share]));
    expect(shares['dx.primary']).toBeCloseTo(41 / 120, 6);
    expect(shares['age.band']).toBeCloseTo(16 / 79, 6);
    expect(shares['therapy.line']).toBeCloseTo(16 / 63, 6);
  });

  /** The hinge of scene 2, as a typed decision rather than a sentence. */
  it('decides a laboratory is needed, naming biomarker X', () => {
    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expect(assessment.labRequest).toEqual({ attributeClass: 'biomarker.x.presence' });
    expect(assessment.coverage).toContainEqual({
      attributeClass: 'biomarker.x.presence',
      notesReporting: 0,
      covered: false,
    });
  });

  it('builds the typed LabRequest that decision implies', () => {
    const { agent } = agentOver(model, records);
    const request = agent.labRequestFor(assessment, { cohortHandle: 'b'.repeat(32), passportChain: ['token'] });
    expect(request).toMatchObject({
      messageType: 'LabRequest',
      attributeClass: 'biomarker.x.presence',
      psi: {
        protocol: 'ecdh-psi-p256',
        dataStructure: 'raw',
        revealIntersection: false,
        outputKind: 'psi-cardinality',
      },
    });
  });

  it('writes a receipt for the plan, for every tool call and for the conclusion', () => {
    expect(receipts.named(SPAN.agentPlan)).toHaveLength(1);
    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('model');
    // Three probes, one narrowing call, 120 reads.
    expect(receipts.named(SPAN.agentToolCall)).toHaveLength(124);
    expect(receipts.named(SPAN.agentConclusion)).toHaveLength(1);
  });

  /**
   * One planning call and one per note. The span carries the endpoint's facts and
   * two hashes, and the text of neither prompt nor completion — a bundle records
   * *that* the model was asked and what was asked, by hash (ADR-006 decision 4).
   */
  it('writes a receipt for every model call, with hashes and no text', () => {
    const calls = receipts.named(SPAN.agentModelCall);
    expect(calls).toHaveLength(121);
    for (const call of calls) {
      expect(call.attributes).toMatchObject({
        'model.endpoint_host': 'router.test',
        'model.signer_binding': 'not-hardware-bound',
        'model.name': 'deterministic/stand-in',
      });
      expect(String(call.attributes['prompt.hash'])).toMatch(/^sha256\/[\w-]{43}$/);
      expect(String(call.attributes['completion.hash'])).toMatch(/^sha256\/[\w-]{43}$/);
    }
    expect(JSON.stringify(calls)).not.toMatch(/DISCHARGE SUMMARY|carcinoma|findings/);
  });

  /**
   * ADR-006: a session bundle is publishable by construction. The exact cohort
   * count is the one number in this run that must not be in it, and a range
   * narrower than the bucket that crossed must not be either, so the receipt says
   * only whether the cohort cleared the floor.
   */
  it('records a band and never the exact count', () => {
    const conclusion = receipts.named(SPAN.agentConclusion)[0];
    expect(conclusion?.attributes['agent.matching_count_band']).toBe('at-or-above-k');
    expect(conclusion?.attributes['agent.passport_k_min']).toBe(10);
    expect(JSON.stringify(receipts.spans)).not.toContain('"47"');
    for (const span of receipts.spans) {
      for (const value of Object.values(span.attributes)) {
        expect(value).not.toBe(47);
      }
    }
  });

  /**
   * The acceptance criterion of SUP-1248: the same data and the same criteria
   * lead to the same decision. Asserted over the whole assessment, not only the
   * decision, because a count that moved between runs would make the recording's
   * claim false even with the decision unchanged.
   */
  it('is reproducible across runs', async () => {
    const again = agentOver(new DeterministicModel(), new LocalRecords());
    expect(await again.agent.assess(committedCriteria())).toEqual(assessment);
  });

  it('never asks the model for prose, and never gets any into the assessment', () => {
    for (const prompt of model.prompts) {
      expect(prompt.system).toMatch(/Answer with a single JSON object and no other text/);
    }
    expect(JSON.stringify(assessment)).not.toMatch(/DISCHARGE SUMMARY|carcinoma|ECOG/);
  });
});

describe('the agent against a model that does not answer with a plan', () => {
  const criteria = committedCriteria();

  it('falls back deterministically and records that it did', async () => {
    const { agent, receipts } = agentOver(
      new ScriptedModel(['I would start by looking at the diagnoses.']),
      new EmptyRecords(),
    );
    await agent.assess(criteria);
    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('fallback');
  });

  it('falls back when the plan is about something nobody asked for', async () => {
    const plan = JSON.stringify({
      probeTerms: { 'smoking.status': ['smoker'] },
      narrowingTerms: { 'dx.primary': ['c50'] },
    });
    const { agent, receipts } = agentOver(new ScriptedModel([plan]), new EmptyRecords());
    await agent.assess(criteria);
    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('fallback');
  });

  it('has a fallback plan that covers every requested class and criterion', () => {
    const plan = fallbackPlan(criteria);
    expect(Object.keys(plan.probeTerms)).toEqual([...criteria.attributeClasses]);
    expect(Object.keys(plan.narrowingTerms)).toEqual(criteria.criteria.map((c) => c.id));
  });
});

describe('the agent against a model that answers badly', () => {
  const criteria = committedCriteria();
  const plan = JSON.stringify({
    probeTerms: Object.fromEntries(criteria.attributeClasses.map((id) => [id, ['carcinoma']])),
    narrowingTerms: Object.fromEntries(criteria.criteria.map((criterion) => [criterion.id, ['carcinoma']])),
  });
  const subsetIds = ['CLN-0001', 'CLN-0002', 'CLN-0003'];
  const subset = subsetDataset(subsetIds);

  /** One scripted completion per note: an extraction call carries one note (`EXTRACTION_BATCH`). */
  const perNote = (finding: (noteId: string) => unknown): string[] =>
    subsetIds.map((noteId) => JSON.stringify({ findings: [finding(noteId)] }));

  /**
   * A value outside a criterion's own domain is *dropped*, not refused: the id is one that was
   * asked for, so this is an answer to the right question with a wrong value in it, and the
   * criterion simply does not match. An unknown **id** is the other case, refused above.
   */
  it('drops a value that is not in the criterion’s vocabulary', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'breast-cancer' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          facts: [{ fact: 'age', value: 50 }],
          attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    // The note was read and reported, so it is not refused — it simply does not
    // satisfy a criterion whose answer this node does not accept.
    expect(assessment.notesRead).toBe(3);
    expect(assessment.matchingCount).toBe(0);
  });

  /**
   * QA's finding on `cohort-dev`, as a test (SUP-1278).
   *
   * The live Router answered every `criterionId` with an id from the **attribute class** list.
   * Before this check that answer was accepted: `domainOf('dx.c50')` is `undefined`, the value
   * filter kept the entry on `?? true`, `satisfies` then found no `dx.primary` value, the first
   * criterion dropped every note, and the run reported a cohort of zero with `notesRefused: 0` —
   * a wrong answer that read as a healthy one. It is now a refused note, which makes the run
   * `not-answerable` instead of quietly empty.
   */
  it('refuses a finding whose criterion ids come from the attribute-class list', async () => {
    const extraction = JSON.stringify({
      findings: ['CLN-0001', 'CLN-0002', 'CLN-0003'].map((noteId) => ({
        noteId,
        values: [
          { criterionId: 'dx.c50', value: 'c50' },
          { criterionId: 'age.band', value: '45-54' },
          { criterionId: 'biomarker.x.presence', value: null },
        ],
        facts: [{ fact: 'age', value: 50 }],
        attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
      })),
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
    // The point of the fix: a count of zero now comes with a decision that says the run could not
    // read the records, instead of looking like a cohort nobody qualified for.
    expect(assessment.decision).toBe('not-answerable');
    expect(assessment.labRequest).toBeUndefined();
  });

  /**
   * A fact is an id like any other: one this request did not send refuses the finding (SUP-1280).
   * Reporting `age.band` as a fact is the same mistake in the other direction — it is a band, and
   * the node asked for a number.
   */
  it('refuses a finding naming a fact nobody asked for', async () => {
    const extraction = JSON.stringify({
      findings: ['CLN-0001', 'CLN-0002', 'CLN-0003'].map((noteId) => ({
        noteId,
        values: [
          { criterionId: 'dx.primary', value: 'c50' },
          { criterionId: 'therapy.line', value: 'second' },
        ],
        facts: [{ fact: 'age.band', value: 50 }],
        attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
      })),
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
    expect(assessment.decision).toBe('not-answerable');
  });

  /** The same for an answer that is still the old shape: a finding with no `facts` at all. */
  it('refuses a batch whose findings carry no facts', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [{ criterionId: 'dx.primary', value: 'c50' }],
          attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRefused).toBe(3);
    expect(assessment.decision).toBe('not-answerable');
  });

  /**
   * The presence record answers about every requested class. A key the request asked about and
   * the answer passed over is not "absent": it is a question nobody answered, and coverage drawn
   * from it would be a conclusion about one (SUP-1280).
   */
  it('refuses a finding whose presence record leaves a requested class unanswered', async () => {
    const extraction = JSON.stringify({
      findings: ['CLN-0001', 'CLN-0002', 'CLN-0003'].map((noteId) => ({
        noteId,
        values: [
          { criterionId: 'dx.primary', value: 'c50' },
          { criterionId: 'therapy.line', value: 'second' },
        ],
        facts: [{ fact: 'age', value: 50 }],
        attributeClassesPresent: { 'dx.c50': true },
      })),
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRefused).toBe(3);
    expect(assessment.decision).toBe('not-answerable');
  });

  /**
   * Coverage of a class a derived criterion supplies is the node's, not the model's (SUP-1280).
   *
   * The model is not asked for `age.band` any more, so it has nothing left to recognise that
   * class by — and asked anyway it answered `false` on every note of a corpus that states an age
   * on every one of them. The number it *was* asked for settles it: a note that states an age
   * reports the class, whatever the model ticked.
   */
  it('reports a derived class present on the strength of the number the note states', async () => {
    const extractions = perNote((noteId) => ({
      noteId,
      values: [
        { criterionId: 'dx.primary', value: 'c50' },
        { criterionId: 'therapy.line', value: 'second' },
      ],
      facts: [{ fact: 'age', value: 50 }],
      attributeClassesPresent: { 'dx.c50': true, 'age.band': false, 'biomarker.x.presence': false },
    }));
    const { agent } = agentOver(new ScriptedModel([plan, ...extractions]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRefused).toBe(0);
    expect(assessment.coverage).toContainEqual({ attributeClass: 'age.band', notesReporting: 3, covered: true });
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expect(assessment.decision).toBe('needs-lab');
  });

  /** And a note that states no number reports nothing, whatever the model ticked. */
  it('reports a derived class absent where the note states no number', async () => {
    const extractions = perNote((noteId) => ({
      noteId,
      values: [
        { criterionId: 'dx.primary', value: 'c50' },
        { criterionId: 'therapy.line', value: 'second' },
      ],
      facts: [{ fact: 'age', value: null }],
      attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
    }));
    const { agent } = agentOver(new ScriptedModel([plan, ...extractions]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.coverage).toContainEqual({ attributeClass: 'age.band', notesReporting: 0, covered: false });
    // And with no age, the band criterion is satisfied by nothing: these notes are not a cohort.
    expect(assessment.matchingCount).toBe(0);
  });

  it('refuses a finding naming an attribute class nobody asked for', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [{ criterionId: 'dx.primary', value: 'c50' }],
          facts: [{ fact: 'age', value: 50 }],
          attributeClassesPresent: { 'smoking.status': true },
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
  });

  it('drops a finding about a note that was not in the batch', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-9999',
          values: [{ criterionId: 'dx.primary', value: 'c50' }],
          facts: [{ fact: 'age', value: 50 }],
          attributeClassesPresent: { 'dx.c50': false, 'age.band': false, 'biomarker.x.presence': false },
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
  });

  it('refuses a whole batch whose answer does not parse', async () => {
    const { agent } = agentOver(new ScriptedModel([plan, 'the notes were unclear']), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
    expect(assessment.decision).toBe('not-answerable');
  });

  /**
   * A criterion id is a boundary token, and `constructor` is one. An object
   * literal indexed with it answers with a function, and the agent would throw in
   * the middle of a run; `domainOf` is a `Map`, so the value is simply outside a
   * domain this build declares nothing for and is kept as reported.
   */
  it('survives a finding about a criterion named after an inherited member', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'constructor', value: 'c50' },
            { criterionId: 'dx.primary', value: 'c50' },
          ],
          facts: [{ fact: 'age', value: 50 }],
          attributeClassesPresent: { 'dx.c50': true, 'age.band': true, 'biomarker.x.presence': false },
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.matchingCount).toBe(0);
  });

  it('refuses a batch the model could not be asked about at all', async () => {
    const failing: ModelPort = {
      endpoint: async () => ({
        host: 'router.test',
        model: 'x',
        evidenceDigest: 'f'.repeat(64),
        signerHardwareBound: false,
      }),
      complete: async () => {
        throw new Error('the endpoint is unreachable');
      },
    };
    const { agent } = agentOver(failing, new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    // Whatever the fallback plan's narrowing found was read and then refused: a
    // batch nobody could be asked about is not a batch of non-matching notes. And
    // a run that extracted nothing has no opinion about coverage, so it does not
    // ask a laboratory for a class the Clinic records perfectly well.
    expect(assessment.notesRead).toBeGreaterThan(0);
    expect(assessment.notesRefused).toBe(assessment.notesRead);
    expect(assessment.matchingCount).toBe(0);
    expect(assessment.decision).toBe('not-answerable');
    expect(assessment.labRequest).toBeUndefined();
  });
});

/**
 * A corpus larger than one tool answer: narrowing is what it is for (SUP-1280).
 *
 * The committed corpus is 120 notes and the node's tool limit is 500, so the agent reads it whole
 * and the plan's terms decide nothing. This is the other side of that rule, which no committed
 * dataset can exercise: a records server reporting more notes than a single answer can carry, where
 * the plan narrows again and a short read is reported as what it is.
 */
describe('the agent over a corpus larger than one tool answer', () => {
  /** The committed notes, served by a dataset that says it holds nine hundred of them. */
  class LargeCorpusRecords implements RecordsPort {
    readonly termCalls: string[][] = [];

    constructor(private readonly inner: LocalRecords) {}

    async listCohortCandidates(terms: readonly string[], limit: number): Promise<CandidateResult> {
      this.termCalls.push([...terms]);
      const result = await this.inner.listCohortCandidates(terms, limit);
      return { ...result, noteCount: 900 };
    }

    async searchNotes(terms: readonly string[], limit: number): Promise<SearchResult> {
      return { ...(await this.inner.searchNotes(terms, limit)), noteCount: 900 };
    }

    async readNote(noteId: string): Promise<NoteResult> {
      return await this.inner.readNote(noteId);
    }
  }

  it('narrows by the plan’s terms, and reports the short read against the corpus', async () => {
    const records = new LargeCorpusRecords(new LocalRecords());
    const { agent } = agentOver(new DeterministicModel(), records);
    const assessment = await agent.assess(committedCriteria());

    // The narrowing call is the last one, and it carries terms this time.
    expect(records.termCalls.at(-1)).not.toEqual([]);
    expect(records.termCalls.at(-1)?.length).toBeGreaterThan(0);
    // 120 notes answered of the 900 the server claims: visible as a short read, which is what
    // `notesRead` against `notesConsidered` is for, rather than as a quietly short count.
    expect(assessment.notesConsidered).toBe(900);
    expect(assessment.notesRead).toBe(120);
  });
});
