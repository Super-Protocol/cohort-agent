import { sha256OfText } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { ClinicAgentService, fallbackPlan } from '../clinic-agent.service.js';
import type { CohortAssessment } from '../contracts.js';
import { type ModelPort, ModelUnavailableError } from '../model/model.port.js';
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
    const request = agent.labRequestFor(assessment, {
      exchangeHash: 'c'.repeat(64),
      cohortHandle: 'b'.repeat(32),
      passportChain: ['token'],
    });
    expect(request).toMatchObject({
      messageType: 'LabRequest',
      attributeClass: 'biomarker.x.presence',
      // The exchange it crosses on, not the one the assessment came from: a laboratory has no
      // business learning which exchange upstream made the Clinic ask (SUP-1246).
      exchangeHash: 'c'.repeat(64),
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
      probeTerms: { 'smoking.status': ['smoker'] },
      narrowingTerms: { 'dx.primary': ['c50'] },
      batchSize: 10,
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
    batchSize: 10,
  });
  const subset = subsetDataset(['CLN-0001', 'CLN-0002', 'CLN-0003']);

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
            { criterionId: 'age.band', value: '45-54' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50'],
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
        attributeClassesPresent: ['dx.c50', 'age.band'],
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
   * The other half of the rule, and the reason it is not symmetric. An unasked **criterion id**
   * means a criterion's answer is missing, which is the defect above; an unasked **attribute
   * class** is surplus and cannot change the coverage of a class that *was* asked about, so the
   * entry is dropped and the note stands. Asked for `dx.c50`, the live Router reports `dx.c34` on
   * a note coded C34 about once per run: refusing those made the cohort depend on their happening
   * not to match (SUP-1278 review).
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

    // The note was read, reported and counted; only the surplus id was dropped. The other two
    // notes of the batch the model said nothing about are the refusals.
    expect(assessment.notesRefused).toBe(2);
    expect(assessment.matchingCount).toBe(1);
    expect(assessment.coverage).toContainEqual({ attributeClass: 'dx.c50', notesReporting: 1, covered: true });
    expect(JSON.stringify(assessment)).not.toContain('smoking.status');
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
          attributeClassesPresent: ['dx.c50'],
        },
      ],
    });
    const { agent } = agentOver(new ScriptedModel([plan, extraction]), new LocalRecords(subset));
    const assessment = await agent.assess(criteria);
    expect(assessment.notesRead).toBe(3);
    expect(assessment.matchingCount).toBe(0);
  });

  /**
   * One retry, and only for an endpoint that could not be reached. A `fetch failed` or a 502 on
   * the way out costs a batch every note in it — ten notes out of the cohort, reading as a wrong
   * count rather than as the outage it was (SUP-1278, seen live twice).
   */
  it('asks a second time when the endpoint could not be reached', async () => {
    const extraction = JSON.stringify({
      findings: [
        {
          noteId: 'CLN-0001',
          values: [
            { criterionId: 'dx.primary', value: 'c50' },
            { criterionId: 'age.band', value: '49' },
            { criterionId: 'therapy.line', value: 'second' },
          ],
          attributeClassesPresent: ['dx.c50'],
        },
      ],
    });
    const answers = [plan, extraction];
    let asked = 0;
    const flaky: ModelPort = {
      endpoint: async () => ({
        host: 'router.test',
        model: 'x',
        evidenceDigest: 'f'.repeat(64),
        signerHardwareBound: false,
      }),
      complete: async (request) => {
        asked += 1;
        // The extraction call fails on the way out, then answers. `RouterModelClient` is what
        // turns a connection that never completed into this error — unwrapped, undici's own
        // `TypeError` reached here and the retry could not fire (SUP-1278 review,
        // `router-model.spec.ts` covers the wrapping).
        if (asked === 2)
          throw new ModelUnavailableError('api.router.test could not be reached for /v1/chat/completions');
        const text = answers.shift() ?? '{}';
        return { text, promptHash: await sha256OfText(request.user), completionHash: await sha256OfText(text) };
      },
    };
    const { agent, receipts } = agentOver(flaky, new LocalRecords(subset));
    const assessment = await agent.assess(criteria);

    expect(assessment.notesRefused).toBe(2);
    expect(assessment.matchingCount).toBe(1);
    // Three attempts left the agent — the plan, the batch that failed, the batch again — and two
    // receipts, because `agent.model.call` is written after a completion comes back: what a bundle
    // records is the call that produced the answer the run used, and the attempt that never
    // arrived is in the log instead.
    expect(asked).toBe(3);
    expect(receipts.named(SPAN.agentModelCall)).toHaveLength(2);
  });

  it('refuses a batch whose every attempt the model could not be asked about', async () => {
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

  /**
   * The number the note states, banded by the agent. The model is asked for 49 and not for
   * `45-54`, because the live Router answered 53 as `55-64` and 42 as `45-54` often enough to move
   * the cohort (SUP-1278): which band a number falls in is arithmetic, and the arithmetic is not
   * the model's.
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
    // 49 is in `45-54`, which the brief asks for, so `age.band` is satisfied rather than dropped.
    expect(assessment.matchingCount).toBe(1);
  });

  it('counts an age no band covers as a note that does not match', async () => {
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
    expect(assessment.matchingCount).toBe(0);
  });

  /**
   * Asked for one `{"findings":[...]}`, the live Router answers with that about eleven calls in
   * twelve and with one of these for the rest (SUP-1278, measured three times over the committed
   * corpus). Each carries exactly the findings that were asked for, so each is read — the same
   * tolerance prose and code fences already get, and no more: the content still goes through the
   * schema and the id checks.
   */
  it.each([
    ['a bare array of findings', (findings: unknown[]) => JSON.stringify(findings)],
    ['the object inside an array', (findings: unknown[]) => JSON.stringify([{ findings }])],
    ['an array it never closes', (findings: unknown[]) => `[${JSON.stringify({ findings })}`],
    ['a single finding under "findings"', (findings: unknown[]) => JSON.stringify({ findings: findings[0] })],
    [
      'one object per note in a row',
      (findings: unknown[]) => findings.map((finding) => JSON.stringify({ findings: finding })).join('\n'),
    ],
    [
      'the object with a remark of the model’s own beside it',
      (findings: unknown[]) => `${JSON.stringify({ findings })}\n{"note":"no receptor assays in this corpus"}`,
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
});

/**
 * What the model is asked, and what a plan may and may not change about the reading. Both are
 * SUP-1278's, and both are properties of the prompts and the agent rather than of a model: a
 * criterion whose values are bands was asking the model to do arithmetic, and a plan that read only
 * its own phrasings of a fact made the cohort short without saying so.
 */
describe('the prompts the agent sends, and the reading they bound', () => {
  const criteria = committedCriteria();

  it('puts every id of the planning prompt in the field it belongs to, and leaves only the terms', async () => {
    const model = new DeterministicModel();
    await agentOver(model, new LocalRecords(subsetDataset(['CLN-0001']))).agent.assess(criteria);
    const planning = model.prompts[0]?.user ?? '';

    const skeleton = JSON.parse(planning.slice(planning.indexOf('{'))) as {
      probeTerms: Record<string, string[]>;
      narrowingTerms: Record<string, string[]>;
      batchSize: number;
    };
    expect(Object.keys(skeleton.probeTerms)).toEqual([...criteria.attributeClasses]);
    expect(Object.keys(skeleton.narrowingTerms)).toEqual(criteria.criteria.map((c) => c.id));
    // The one thing left for the model to decide is the terms.
    expect(Object.values(skeleton.probeTerms).every((terms) => terms.length === 0)).toBe(true);
    expect(Object.values(skeleton.narrowingTerms).every((terms) => terms.length === 0)).toBe(true);
  });

  it('asks for the number a banded criterion’s note states, and for a vocabulary member otherwise', () => {
    const user = extractionUserPrompt({
      criterionIds: criteria.criteria.map((c) => c.id),
      attributeClasses: criteria.attributeClasses,
      notes: [{ noteId: 'CLN-0001', text: 'a note' }],
    });
    expect(user).toContain('- age.band: the whole number the note states');
    expect(user).toContain('- dx.primary: c50 | c34 | c18 | c61');
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('Which band it falls in is not yours to work out');
  });

  /**
   * A plan may widen what is read and may not narrow it. This plan's narrowing terms match no note
   * at all; without the deterministic floor the agent would read nothing, extract nothing and
   * report a cohort of 0 over a corpus it never looked at.
   */
  it('reads what the deterministic plan would have read even when the plan’s terms match nothing', async () => {
    const plan = JSON.stringify({
      probeTerms: Object.fromEntries(criteria.attributeClasses.map((id) => [id, ['carcinoma']])),
      narrowingTerms: Object.fromEntries(criteria.criteria.map((c) => [c.id, ['zzzz-no-such-phrase']])),
      batchSize: 10,
    });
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
