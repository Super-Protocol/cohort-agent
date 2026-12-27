import { SPAN } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { ClinicAgentService, fallbackPlan } from '../clinic-agent.service.js';
import type { CohortAssessment } from '../contracts.js';
import type { ModelPort } from '../model/model.port.js';
import { EXTRACTION_SYSTEM_PROMPT, extractionUserPrompt } from '../prompts.js';
import type { RecordsPort } from '../records.client.js';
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
   * One planning call and twelve batches of ten notes. The span carries the
   * endpoint's facts and two hashes, and the text of neither prompt nor
   * completion — a bundle records *that* the model was asked and what was asked,
   * by hash (ADR-006 decision 4).
   */
  it('writes a receipt for every model call, with hashes and no text', () => {
    const calls = receipts.named(SPAN.agentModelCall);
    expect(calls).toHaveLength(13);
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
      probes: [{ attributeClass: 'smoking.status', terms: ['smoker'] }],
      narrowing: [{ criterionId: 'dx.primary', terms: ['c50'] }],
      batchSize: 10,
    });
    const { agent, receipts } = agentOver(new ScriptedModel([plan]), new EmptyRecords());
    await agent.assess(criteria);
    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('fallback');
  });

  it('has a fallback plan that covers every requested class and criterion', () => {
    const plan = fallbackPlan(criteria);
    expect(plan.probes.map((probe) => probe.attributeClass)).toEqual(criteria.attributeClasses);
    expect(plan.narrowing.map((entry) => entry.criterionId)).toEqual(criteria.criteria.map((c) => c.id));
  });
});

describe('the agent against a model that answers badly', () => {
  const criteria = committedCriteria();
  const plan = JSON.stringify({
    probes: criteria.attributeClasses.map((attributeClass) => ({ attributeClass, terms: ['carcinoma'] })),
    narrowing: criteria.criteria.map((criterion) => ({ criterionId: criterion.id, terms: ['carcinoma'] })),
    batchSize: 10,
  });
  const subset = subsetDataset(['CLN-0001', 'CLN-0002', 'CLN-0003']);

  /**
   * SUP-1278: the note is refused and counted, not trimmed down to the values this node does
   * accept. A finding whose value is outside its criterion's vocabulary would satisfy nothing
   * once the value is dropped, which is indistinguishable from a note that genuinely does not
   * match — and a count short by every such note is exactly what a run must not report as healthy.
   */
  it('refuses the note whose value is not in the criterion’s vocabulary, and only that one', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'breast-cancer' },
            { criterionId: 'age.band', value: '45-54' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50'],
        },
        {
          noteId: 'CLN-0002',
          values: [{ criterionId: 'dx.primary', value: 'c34' }],
          attributeClassesPresent: ['age.band'],
        },
        {
          noteId: 'CLN-0003',
          values: [{ criterionId: 'dx.primary', value: 'c34' }],
          attributeClassesPresent: ['age.band'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(1);
    expect(assessment.matchingCount).toBe(0);
  });

  /**
   * The shape the live Confidential Router actually answered with (SUP-1278): the ids of the
   * **attribute classes** where the criterion ids belong. `dx.c50` has no closed domain, so the
   * old filter kept the entry as if it were fine; `dx.primary` was then on no note, the first
   * criterion removed all of them, and a cohort of 0 was reported with `notesRefused: 0` — a red
   * run wearing a green one's numbers. It is the whole batch that is refused now.
   */
  it('refuses a finding that answers criterion ids with attribute classes', async () => {
    const extraction = JSON.stringify({
      findings: ['CLN-0001', 'CLN-0002', 'CLN-0003'].map((noteId) => ({
        noteId,
        values: [
          { criterionId: 'dx.c50', value: 'c50' },
          { criterionId: 'age.band', value: '45-54' },
          { criterionId: 'biomarker.x.presence', value: null },
        ],
        attributeClassesPresent: ['dx.c50', 'age.band'],
      })),
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(3);
    expect(assessment.matchingCount).toBe(0);
    // Nothing was extracted, so the run has no opinion about coverage and does not send a
    // laboratory after a class the Clinic may well record.
    expect(assessment.decision).toBe('not-answerable');
    expect(assessment.labRequest).toBeUndefined();
  });

  /**
   * The other half of SUP-1278's rule, and the reason it is not symmetric. Asked for
   * `dx.c50`, the live Router reports `dx.c34` on a note coded C34 — a class nobody asked about,
   * answered correctly. It is surplus rather than a missing answer: it cannot change the coverage
   * of a class that *was* asked about. So it is dropped and the note stands, where a criterion id
   * nobody asked about refuses the note.
   */
  it('drops an attribute class nobody asked about and keeps the note', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'c50' },
            { criterionId: 'age.band', value: '49' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50', 'smoking.status'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRefused).toBe(2);
    expect(assessment.matchingCount).toBe(1);
    expect(assessment.coverage).toContainEqual({ attributeClass: 'dx.c50', notesReporting: 1, covered: true });
    expect(JSON.stringify(assessment)).not.toContain('smoking.status');
  });

  /**
   * About once in a dozen calls the live Router answers a batch with the bare array instead of the
   * object around it (SUP-1278). The content is what was asked for, so it is read — the same
   * tolerance prose and code fences already get, and no more.
   */
  it.each([
    ['a bare array of findings', (findings: unknown[]) => JSON.stringify(findings)],
    ['the object inside an array', (findings: unknown[]) => JSON.stringify([{ findings }])],
    [
      'the object followed by a second answer',
      (findings: unknown[]) => `${JSON.stringify({ findings })} {"findings":[]}`,
    ],
    ['a single finding under "findings"', (findings: unknown[]) => JSON.stringify({ findings: findings[0] })],
    ['an array it never closes', (findings: unknown[]) => `[${JSON.stringify({ findings })}`],
    [
      'one object per note in a row',
      (findings: unknown[]) => findings.map((f) => JSON.stringify({ findings: f })).join('\n'),
    ],
  ])('reads an extraction answered as %s', async (_shape, wrap) => {
    const extraction = wrap([
      {
        noteId: 'CLN-0001',
        values: [
          { criterionId: 'dx.primary', value: 'c50' },
          { criterionId: 'age.band', value: '49' },
          { criterionId: 'therapy.line', value: 'second' },
        ],
        attributeClassesPresent: ['dx.c50'],
      },
    ]);
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.matchingCount).toBe(1);
  });

  /**
   * The number the note states, put in its band by the agent. The model is asked for 49 and not
   * for `45-54`, because the live Router answered 53 as `55-64` often enough to move the cohort
   * (SUP-1278): which band a number falls in is arithmetic, and the arithmetic is not the model's.
   */
  it('puts the whole number an extraction reports into its band', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'c50' },
            { criterionId: 'age.band', value: '49' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50', 'age.band'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    // 49 is in `45-54`, which the brief asks for; `age.band` is reported satisfied and not refused.
    expect(assessment.notesRefused).toBe(2);
    expect(assessment.matchingCount).toBe(1);
  });

  it('counts an age no band covers as a note that does not match, not as one it refuses', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'c50' },
            { criterionId: 'age.band', value: '92' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50', 'age.band'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRefused).toBe(2);
    expect(assessment.matchingCount).toBe(0);
  });

  it('drops a finding about a note that was not in the batch', async () => {
    const extraction = JSON.stringify({
      findings: [
        { noteId: 'CLN-9999', values: [{ criterionId: 'dx.primary', value: 'c50' }], attributeClassesPresent: [] },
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
   * A criterion id is a boundary token, and `constructor` is one. An object literal indexed with
   * it answers with a function, and the agent would throw in the middle of a run; every lookup on
   * this path is a `Set` or a `Map`, so the id is simply one nobody asked about and the finding is
   * refused like any other answer to a different question.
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
          attributeClassesPresent: ['dx.c50'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.notesRefused).toBe(3);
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
 * What the model is asked, and what a plan may and may not change about the reading.
 *
 * Both are SUP-1278's findings against the live Router, and both are properties of the prompts
 * rather than of a particular model: the ids of two lists were interchangeable in the asking, and
 * a plan that read only its own phrasings of a fact made the cohort short without saying so.
 */
describe('the prompts the agent sends, and the reading they bound', () => {
  const criteria = committedCriteria();

  it('puts each id in the planning prompt in the field it belongs to, and nowhere else', async () => {
    const model = new DeterministicModel();
    await agentOver(model, new LocalRecords(subsetDataset(['CLN-0001']))).agent.assess(criteria);
    const planning = model.prompts[0]?.user ?? '';

    const skeleton = JSON.parse(planning.slice(planning.indexOf('{'))) as {
      probes: { attributeClass: string; terms: string[] }[];
      narrowing: { criterionId: string; terms: string[] }[];
      batchSize: number;
    };
    expect(skeleton.probes.map((probe) => probe.attributeClass)).toEqual(criteria.attributeClasses);
    expect(skeleton.narrowing.map((entry) => entry.criterionId)).toEqual(criteria.criteria.map((c) => c.id));
    // The one thing left for the model to decide is the terms.
    expect(skeleton.probes.every((probe) => probe.terms.length === 0)).toBe(true);
    expect(skeleton.narrowing.every((entry) => entry.terms.length === 0)).toBe(true);
  });

  it('names the criterion ids and the attribute classes of an extraction as two separate lists', () => {
    const user = extractionUserPrompt({
      criterionIds: criteria.criteria.map((c) => c.id),
      attributeClasses: criteria.attributeClasses,
      notes: [{ noteId: 'CLN-0001', text: 'a note' }],
    });
    const criterionBlock = user.slice(user.indexOf('CRITERION IDS'), user.indexOf('ATTRIBUTE CLASSES'));
    const classBlock = user.slice(user.indexOf('ATTRIBUTE CLASSES'), user.indexOf('Notes:'));

    for (const id of criteria.criteria.map((c) => c.id)) expect(criterionBlock).toContain(`"${id}"`);
    for (const id of criteria.attributeClasses) expect(classBlock).toContain(`"${id}"`);
    // `dx.c50` is a class and never a criterion id; `dx.primary` is a criterion id and never a
    // class. `age.band` is deliberately not asserted either way — it is in both lists, which is
    // what made them look like one list to the model in the first place.
    expect(criterionBlock).not.toContain('dx.c50');
    expect(classBlock).not.toContain('dx.primary');
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('they are not interchangeable');
  });

  /**
   * A plan may widen what is read and may not narrow it. This plan's narrowing terms match no
   * note at all; without the deterministic floor the agent would read nothing, extract nothing and
   * report a cohort of 0 over a corpus it never looked at.
   */
  it('reads what the deterministic plan would have read even when the plan’s terms match nothing', async () => {
    const plan = JSON.stringify({
      probes: criteria.attributeClasses.map((attributeClass) => ({ attributeClass, terms: ['carcinoma'] })),
      narrowing: criteria.criteria.map((criterion) => ({ criterionId: criterion.id, terms: ['zzzz-no-such-phrase'] })),
      batchSize: 10,
    });
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'c50' },
            { criterionId: 'age.band', value: '45-54' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50', 'age.band'],
        },
      ],
    });
    const records = new LocalRecords(subsetDataset(['CLN-0001']));
    const { agent, receipts } = agentOver(new ScriptedModel([plan, extraction]), records);
    const assessment = await agent.assess(criteria);

    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('model');
    expect(assessment.notesRead).toBe(1);
    expect(assessment.matchingCount).toBe(1);
    // The widening is the union of both plans' terms, so the model's own terms are still sent.
    const narrowing = records.calls.filter((call) => call.tool === 'list_cohort_candidates').at(-1);
    expect(narrowing?.argument).toContain('zzzz-no-such-phrase');
    expect(narrowing?.argument).toContain('c50');
  });
});
