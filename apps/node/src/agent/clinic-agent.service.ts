import { sha256OfJson, sha256OfText } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { CohortCriteria, LabRequest } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { identifiersForReferences } from '../psi/cohort-identifiers.js';
import type { NodeReceipts } from '../receipts/receipts.port.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { assembleCohort, countBand } from './cohort.js';
import {
  type CohortAssessment,
  type CohortPlan,
  cohortPlanSchema,
  extractedFindingsSchema,
  type NoteFinding,
} from './contracts.js';
import {
  MODEL,
  ModelBlockedError,
  type ModelCompletion,
  type ModelGuardrails,
  type ModelPort,
  ModelUnavailableError,
} from './model/model.port.js';
import {
  EXTRACTION_SYSTEM_PROMPT,
  extractionUserPrompt,
  PLANNING_SYSTEM_PROMPT,
  planningUserPrompt,
} from './prompts.js';
import { RECORDS, type RecordsPort } from './records.client.js';
import { domainOf, normaliseValue } from './vocabulary.js';

/** The narrowing and probe calls ask for at most this many notes at a time. */
const TOOL_LIMIT = 500;

/**
 * Notes per extraction call. Measured, and the node's decision rather than the plan's.
 *
 * How much goes in one prompt is an engineering choice, not a reading one, and it is paid for in
 * accuracy: against the live Confidential Router ten notes per call misread one to two therapy
 * lines in 120 — a different note on each run, since which note loses the attention is not stable
 * — and five per call was no better. One note per call read the committed corpus exactly: 120 of
 * 120 diagnoses, ages and therapy lines, over two separate sweeps (SUP-1280). A batch is an
 * optimisation, and this one was bought with a wrong number on screen.
 *
 * The cost is a model call per note, which for a corpus the node can read whole is the same order
 * as reading it: 120 calls, about three minutes against the live Router.
 */
const EXTRACTION_BATCH = 1;

/**
 * The Clinic's local agent (architecture 5.3, the hinge of scene 2).
 *
 * It runs entirely inside the perimeter: it reads notes through `records-mcp` on
 * the Pod network, it reasons with the Confidential Router over a pinned channel,
 * and the only thing it hands the rest of the node is a typed
 * {@link CohortAssessment}. The agent's own reasoning — the model's prose — never
 * reaches the egress gateway, because no field of anything it produces is text
 * (ADR-004 item 5, `contracts.ts`).
 *
 * Three steps, each with a receipt:
 *
 *  1. **Plan** (`agent.plan`). The model is asked which terms would find each
 *     criterion and each requested attribute class in prose. Its answer is typed
 *     and checked against the request; a plan that does not parse, or that names
 *     something nobody asked for, is replaced by a deterministic fallback and the
 *     receipt says which it was.
 *  2. **Read** (`agent.tool.call`, one per call). Probe the corpus for each
 *     requested attribute class, narrow to candidates, read them.
 *  3. **Extract and conclude** (`agent.model.call`, then `agent.conclusion`). The
 *     model reports vocabulary members per note — or, where a criterion's values are bands over a
 *     number the note states, that number, which `normaliseValue` bands here rather than in the
 *     completion; `assembleAssessment` computes the count, the dropout and the coverage, and the
 *     coverage is what decides whether a laboratory is needed.
 */
@Injectable()
export class ClinicAgentService {
  readonly #logger = new Logger(ClinicAgentService.name);
  /** PSI inputs by exchange hash. Bounded by the sessions this node is running. */
  readonly #cohorts = new Map<string, readonly string[]>();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(MODEL) private readonly model: ModelPort,
    @Inject(RECORDS) private readonly records: RecordsPort,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
  ) {}

  /**
   * The PSI inputs for an exchange this agent assessed, or `undefined`.
   *
   * The cohort as the protocol takes it: one lower-case sha-256 digest per patient, in the
   * identifier space a laboratory's set is written in. The local references they were derived from
   * are not kept — hashing is one way and the driver has no use for them.
   */
  cohortIdentifiers(exchangeHash: string): readonly string[] | undefined {
    return this.#cohorts.get(exchangeHash);
  }

  /** Forget a cohort once its run is over. */
  forgetCohort(exchangeHash: string): void {
    this.#cohorts.delete(exchangeHash);
  }

  async assess(criteria: CohortCriteria): Promise<CohortAssessment> {
    /* The store every receipt of this run is filed in, resolved once from the
       exchange this run is about (ADR-010 §5.1). A field would be the last
       caller's: one Clinic assesses for two sponsors, and a node that answered
       both would file one run's notes under the other's session. */
    const receipts = this.recorders.forExchange(criteria.exchangeHash).receipts;
    const datasetId = this.config.boundary.datasetId;
    if (datasetId === null) {
      throw new Error('this organization holds no dataset; there is nothing for a local agent to read');
    }

    const plan = await this.#plan(criteria, receipts);

    // 1. Probe for every requested attribute class, over the whole corpus. A class
    //    with no hit anywhere is one this dataset does not record — and that is a
    //    fact about the records, not about the boundary: the Clinic's policy set
    //    permits exchanging over `biomarker.x.presence`, the notes simply never
    //    report it.
    const probeMatches = new Map<string, readonly string[]>();
    let notesConsidered = 0;
    // A tool answer that was cut by its limit cannot support a conclusion about coverage: the
    // notes it left out are notes nobody looked at. `records-mcp` reports it, so the agent carries
    // it through to the decision rather than reading a short list as the whole corpus.
    let truncated = false;
    for (const [attributeClass, terms] of Object.entries(plan.probeTerms)) {
      const result = await this.#tool(receipts, 'list_cohort_candidates', { terms, limit: TOOL_LIMIT }, () =>
        this.records.listCohortCandidates(terms, TOOL_LIMIT),
      );
      probeMatches.set(
        attributeClass,
        result.candidates.map((candidate) => candidate.noteId),
      );
      notesConsidered = Math.max(notesConsidered, result.noteCount);
      truncated ||= result.truncated;
    }

    // 2. Narrow, then read. The union of the plan's narrowing terms and the deterministic
    //    plan's: a criterion is decided by extraction, so narrowing only bounds how much is
    //    read, and a plan may *widen* that but not narrow it below what a run without a model
    //    would have read.
    //
    //    The floor is the recall of the count, not belt and braces. A model plans in the
    //    phrasings a note would use — "second-line systemic therapy" — and this corpus states the
    //    same fact eight other ways, so a plan that reads only its own phrasings leaves matching
    //    notes unread and the cohort comes out short; `notesRead < notesConsidered` says a short
    //    read happened but not that the count is wrong because of it, and the two readings of the
    //    same corpus differed by 37 notes between plans (SUP-1278). The deterministic terms are
    //    the criterion values themselves, so every note stating a value anyone asked about is read
    //    whatever the model thought of.
    //
    //    And where there is nothing to bound, nothing is narrowed at all: a corpus that fits
    //    inside one tool answer is read **whole**, by asking for candidates with no terms. The
    //    floor below kept the count from moving with the plan, but the plan still chose which 83
    //    of the 120 notes were read, and `notesRead` is on the screen the recording shows
    //    (SUP-1280). Above the limit the floor is what a plan may not read less than.
    const wholeCorpus = notesConsidered > 0 && notesConsidered <= TOOL_LIMIT && !truncated;
    const narrowingTerms = wholeCorpus
      ? []
      : [
          ...new Set(
            [...Object.values(plan.narrowingTerms), ...Object.values(fallbackPlan(criteria).narrowingTerms)].flat(),
          ),
        ];
    const candidates = await this.#tool(
      receipts,
      'list_cohort_candidates',
      { terms: narrowingTerms, limit: TOOL_LIMIT },
      () => this.records.listCohortCandidates(narrowingTerms, TOOL_LIMIT),
    );
    this.#logger.log(
      wholeCorpus
        ? `${notesConsidered} notes fit this node's tool limit; reading the corpus whole`
        : `${notesConsidered} notes exceed this node's tool limit; narrowing by the plan's terms and the floor`,
    );
    notesConsidered = Math.max(notesConsidered, candidates.noteCount);
    truncated ||= candidates.truncated;

    const notes: { noteId: string; text: string }[] = [];
    for (const candidate of candidates.candidates) {
      const note = await this.#tool(receipts, 'read_note', { noteId: candidate.noteId }, () =>
        this.records.readNote(candidate.noteId),
      );
      if (note.found && note.text !== undefined) notes.push({ noteId: candidate.noteId, text: note.text });
    }

    // 3. Extract in batches, and count what the vocabulary refused.
    const criterionIds = criteria.criteria.map((criterion) => criterion.id);
    const findings: NoteFinding[] = [];
    let refused = 0;
    for (const batch of chunk(notes, EXTRACTION_BATCH)) {
      const extracted = await this.#extract(batch, criterionIds, criteria.attributeClasses, receipts);
      findings.push(...extracted.findings);
      refused += extracted.refused;
    }

    const { assessment, references } = assembleCohort({
      datasetId,
      exchangeHash: criteria.exchangeHash,
      criteria,
      notesConsidered,
      notesReadIds: notes.map((note) => note.noteId),
      notesRefused: refused,
      truncated,
      findings,
      probeMatches,
    });

    if (truncated) {
      this.#logger.warn(`a tool answer for ${criteria.exchangeHash} was truncated; the run is not answerable`);
    }

    const { kMin } = this.config.boundary.passportScope;
    const conclusionSpanId = receipts.emit({
      name: SPAN.agentConclusion,
      attributes: {
        'agent.dataset_id': datasetId,
        'agent.decision': assessment.decision,
        'agent.notes_considered': assessment.notesConsidered,
        'agent.notes_read': assessment.notesRead,
        'agent.notes_refused': assessment.notesRefused,
        'agent.truncated': assessment.truncated,
        // Never the count, and never a range narrower than the one that crossed:
        // this bundle is publishable (ADR-006, `countBand`).
        'agent.matching_count_band': countBand(assessment.matchingCount, kMin),
        'agent.passport_k_min': kMin,
        'agent.missing_attribute_classes': [...assessment.missingAttributeClasses],
        'agent.assessment_hash': await sha256OfJson(assessment as never),
      },
    });

    // The cohort itself, hashed into the shared identifier space, for the PSI party and nobody
    // else. Kept beside the assessment rather than inside it: the assessment is rendered, and the
    // references these came from are the one thing in this run that names patients (SUP-1246).
    this.#cohorts.set(criteria.exchangeHash, identifiersForReferences(references));

    this.#logger.log(
      `assessment for ${criteria.exchangeHash}: ${assessment.decision}` +
        (assessment.labRequest === undefined ? '' : ` (${assessment.labRequest.attributeClass})`),
    );
    return { ...assessment, conclusionSpanId };
  }

  /**
   * The typed `LabRequest` an assessment implies.
   *
   * It is built here and sent by the egress gateway, which is the only place a
   * message becomes bytes. The PSI parameters are the configuration SUP-1239
   * measured and ADR-004 fixed; nothing about them is negotiable per request.
   */
  labRequestFor(
    assessment: CohortAssessment,
    args: { exchangeHash: string; cohortHandle: string; passportChain: readonly string[] },
  ): LabRequest {
    if (assessment.labRequest === undefined) {
      throw new Error(`the assessment for ${assessment.exchangeHash} does not ask for a laboratory`);
    }
    return {
      messageType: 'LabRequest',
      // The exchange this request *crosses on* — the Clinic's own with the laboratory — and not
      // the one the assessment came from. The gateway holds a message to the session it travels on
      // (`request-basis`), and a laboratory has no business learning which exchange upstream of it
      // made the Clinic ask (SUP-1246).
      exchangeHash: args.exchangeHash,
      cohortHandle: args.cohortHandle,
      attributeClass: assessment.labRequest.attributeClass,
      psi: {
        protocol: 'ecdh-psi-p256',
        dataStructure: 'raw',
        revealIntersection: false,
        outputKind: 'psi-cardinality',
      },
      passportChain: [...args.passportChain],
    };
  }

  /**
   * One tool call and the receipt for it.
   *
   * The receipt is written here rather than in the records client because reading
   * a note is a step of this run: the bundle has to account for every note the
   * agent read whatever transport reached the records server. What it records is
   * the tool, the hash of its arguments and the hash of its answer — so a reader
   * can tell that 120 notes were read and which call read them, and never what
   * any of them said (ADR-006 decision 4).
   */
  /**
   * One model call and the receipt for it.
   *
   * `model.*` comes from the port, `prompt.hash` and `completion.hash` from the
   * call, and the text of neither is anywhere in the span: a bundle records that
   * a completion was asked for and what was asked, by hash, and never what was
   * said (ADR-006 decision 4, architecture 5.3). The waived signer binding is
   * recorded here as what was observed, so `verify` can print it.
   */
  async #complete(request: { system: string; user: string }, receipts: NodeReceipts): Promise<string> {
    const facts = await this.model.endpoint();
    const endpoint = {
      'model.endpoint_host': facts.host,
      'model.evidence_digest': facts.evidenceDigest,
      'model.signer_binding': facts.signerHardwareBound ? 'hardware-bound' : 'not-hardware-bound',
      'model.name': facts.model,
    };
    let completion: ModelCompletion;
    try {
      completion = await this.model.complete(request);
    } catch (cause) {
      // A completion a rail stopped is still a model call this run made, and a bundle
      // that did not account for it would be a bundle in which a blocked prompt and a
      // prompt nobody sent look the same (ADR-010 §8.3). The span carries the prompt
      // hash and no completion hash, because there was no completion.
      if (!(cause instanceof ModelBlockedError)) throw cause;
      receipts.emit({
        name: SPAN.agentModelCall,
        attributes: {
          ...endpoint,
          'prompt.hash': cause.promptHash,
          ...guardrailAttributes(cause.guardrails),
        },
      });
      throw cause;
    }
    receipts.emit({
      name: SPAN.agentModelCall,
      attributes: {
        ...endpoint,
        'prompt.hash': completion.promptHash,
        'completion.hash': completion.completionHash,
        ...guardrailAttributes(completion.guardrails),
      },
    });
    return completion.text;
  }

  /**
   * The same completion, asked for once more when the endpoint could not be reached.
   *
   * Not leniency about an answer — a completion that arrived and did not parse is a refusal and
   * stays one. This is about the ones that never arrived: a `fetch failed` or a 502 from the Router
   * costs every note of that call, which is a note out of the cohort and a live run that reads
   * as a wrong count rather than as the outage it was (seen twice on 2026-12-27, SUP-1278). One
   * retry, with the identical request so the prompt hash is the same, and both calls recorded —
   * the bundle should show that the endpoint was asked twice, not hide it.
   */
  async #completeOnce(
    request: { system: string; user: string },
    what: string,
    receipts: NodeReceipts,
  ): Promise<string> {
    try {
      return await this.#complete(request, receipts);
    } catch (cause) {
      if (!(cause instanceof ModelUnavailableError)) throw cause;
      this.#logger.warn(`${what} could not be asked for (${messageOf(cause)}); asking once more`);
      return await this.#complete(request, receipts);
    }
  }

  async #tool<T>(
    receipts: NodeReceipts,
    tool: string,
    args: Record<string, unknown>,
    call: () => Promise<T>,
  ): Promise<T> {
    const result = await call();
    receipts.emit({
      name: SPAN.agentToolCall,
      attributes: {
        'agent.tool': tool,
        'agent.tool_arguments_hash': await sha256OfJson(args as never),
        'agent.tool_result_hash': await sha256OfText(JSON.stringify(result)),
      },
    });
    return result;
  }

  async #plan(criteria: CohortCriteria, receipts: NodeReceipts): Promise<CohortPlan> {
    // The classes the boundary in force declares, not the ones the pack was
    // mounted with: an officer who narrowed them through the console narrowed
    // what this organization will answer about, and a prompt listing the wider
    // set would be asking the model for a class the next Cedar decision refuses
    // (ADR-010 §5.3).
    const attributeClasses = this.boundary.attributeClasses;
    let plan = fallbackPlan(criteria);
    let source: 'model' | 'fallback' = 'fallback';

    try {
      const completion = await this.#completeOnce(
        { system: PLANNING_SYSTEM_PROMPT, user: planningUserPrompt(criteria, attributeClasses) },
        'a plan',
        receipts,
      );
      const parsed = cohortPlanSchema.safeParse(parseJsonObject(completion));
      if (parsed.success && coversRequest(parsed.data, criteria)) {
        plan = parsed.data;
        source = 'model';
      } else {
        // Said out loud: a plan that did not parse is the one case where this
        // agent proceeds on something the model did not produce, and a silent
        // fallback would make the run look like the model's work when it was not.
        this.#logger.warn(
          `the planning completion was not a plan for this request; using the deterministic fallback` +
            (parsed.success ? '' : `: ${parsed.error.issues[0]?.message ?? 'it did not parse'}`),
        );
      }
    } catch (cause) {
      this.#logger.warn(`the model could not be asked for a plan (${messageOf(cause)}); using the fallback`);
    }

    receipts.emit({
      name: SPAN.agentPlan,
      attributes: {
        'agent.plan_source': source,
        'agent.plan_hash': await sha256OfJson(plan as never),
        'agent.criteria_hash': await sha256OfJson(criteria as never),
        'agent.probe_classes': Object.keys(plan.probeTerms),
      },
    });
    return plan;
  }

  async #extract(
    notes: readonly { noteId: string; text: string }[],
    criterionIds: readonly string[],
    attributeClasses: readonly string[],
    receipts: NodeReceipts,
  ): Promise<{ findings: NoteFinding[]; refused: number }> {
    let text: string;
    try {
      text = await this.#completeOnce(
        { system: EXTRACTION_SYSTEM_PROMPT, user: extractionUserPrompt({ criterionIds, attributeClasses, notes }) },
        `a batch of ${notes.length} notes`,
        receipts,
      );
    } catch (cause) {
      // A batch the model could not read is a batch of refused notes, not a batch
      // of non-matching ones: the count is reported short and `notesRefused` says
      // by how much.
      this.#logger.warn(`a batch of ${notes.length} notes could not be extracted: ${messageOf(cause)}`);
      return { findings: [], refused: notes.length };
    }

    const parsed = extractedFindingsSchema.safeParse(parseFindings(text));
    if (!parsed.success) {
      this.#logger.warn(`an extraction answer did not match the published shape; ${notes.length} notes refused`);
      return { findings: [], refused: notes.length };
    }

    const asked = new Set(notes.map((note) => note.noteId));
    const wantedCriteria = new Set(criterionIds);
    const wantedClasses = new Set(attributeClasses);
    const findings: NoteFinding[] = [];
    const seen = new Set<string>();
    let nonConforming = 0;
    let surplusClasses = 0;
    for (const finding of parsed.data.findings) {
      // A finding about a note that was not in this batch is dropped: the model
      // does not get to add records to a cohort.
      if (!asked.has(finding.noteId) || seen.has(finding.noteId)) continue;
      seen.add(finding.noteId);

      // A `criterionId` nobody asked for refuses the whole finding, and the note is counted as
      // unread.
      //
      // This is the check that was missing. The previous version *dropped* an unrecognised
      // `criterionId` — `domainOf` answers `undefined` for one, and the filter kept the entry on
      // `?? true` — so when the live Router answered every `criterionId` with an attribute-class
      // id, every criterion found no value, every note fell out at the first criterion, and the
      // run reported a cohort of zero with `notesRefused: 0`. A wrong answer read as a healthy
      // one. An answer about a criterion this node never sent is not a partial answer; it is an
      // answer to a different question, and counting it is what makes the run red (SUP-1278).
      const unknownCriterion = finding.values.find((value) => !wantedCriteria.has(value.criterionId));
      if (unknownCriterion !== undefined) {
        nonConforming += 1;
        continue;
      }

      // A presence record that passes over a requested class is not an answer about it: that class
      // was asked about, and coverage drawn from a question nobody answered is not coverage. One
      // missing key refuses the finding, as an unknown criterion does.
      const answered = Object.keys(finding.attributeClassesPresent);
      if (!attributeClasses.every((id) => answered.includes(id))) {
        nonConforming += 1;
        continue;
      }
      const present = Object.entries(finding.attributeClassesPresent)
        .filter(([, isPresent]) => isPresent)
        .map(([attributeClass]) => attributeClass);

      // The arithmetic the model is no longer asked to do: a whole number reported for a criterion
      // whose values are bands becomes the band it falls in, here rather than in the completion.
      const values = finding.values.map((value) => ({
        criterionId: value.criterionId,
        value: value.value === null ? null : normaliseValue(value.criterionId, value.value),
      }));
      findings.push({
        noteId: finding.noteId,
        // A value outside a criterion's own closed domain is dropped rather than refusing the
        // finding: the id is one that was asked for, so this is an answer to the right question
        // with a wrong value in it, and the criterion then simply does not match.
        values: values.filter(
          (value) => value.value === null || (domainOf(value.criterionId)?.includes(value.value) ?? true),
        ),
        // The classes this note reports: the keys the answer ticked, and only ones that were
        // asked about. An id nobody asked for is still *dropped* rather than refusing the note —
        // it cannot change the coverage of a class that was asked about, and refusing it throws
        // away a note that was read correctly (SUP-1278 review) — but with the ids as keys rather
        // than as a list the model composes, there are far fewer of them to drop (SUP-1280).
        attributeClassesPresent: present.filter((id) => wantedClasses.has(id)),
      });
      surplusClasses += present.filter((id) => !wantedClasses.has(id)).length;
    }

    if (nonConforming > 0) {
      // Named, with the count, because a systematically wrong answer is a prompt problem: one
      // finding is the model slipping, every finding is the two id lists having looked like one.
      this.#logger.warn(
        `${nonConforming} finding(s) named a criterion this request did not send; those notes are refused`,
      );
    }
    if (surplusClasses > 0) {
      // Said out loud rather than silently filtered: silence about what a completion contained is
      // what let SUP-1278 read as a healthy run for as long as it did.
      this.#logger.warn(`${surplusClasses} reported attribute class(es) nobody asked about; those entries are ignored`);
    }
    return { findings, refused: notes.length - findings.length };
  }
}

/**
 * The plan used when the model cannot be reached or did not answer with one.
 *
 * It is written out rather than derived so that a reader can see exactly what a
 * run without the model does: probe for every requested attribute class by its
 * own id, narrow by every criterion value that was asked for, and read ten notes
 * at a time. It finds less than a good plan does, and it never finds something a
 * note does not say.
 */
export function fallbackPlan(criteria: CohortCriteria): CohortPlan {
  const probeTerms: Record<string, string[]> = {};
  for (const attributeClass of criteria.attributeClasses) {
    probeTerms[attributeClass] = [attributeClass, attributeClass.replaceAll('.', ' ')];
  }
  const narrowingTerms: Record<string, string[]> = {};
  for (const criterion of criteria.criteria) narrowingTerms[criterion.id] = termsOf(criterion);
  return {
    probeTerms: Object.keys(probeTerms).length > 0 ? probeTerms : { unspecified: ['unspecified'] },
    narrowingTerms: Object.keys(narrowingTerms).length > 0 ? narrowingTerms : { unspecified: ['unspecified'] },
  };
}

function termsOf(criterion: CohortCriteria['criteria'][number]): string[] {
  const value = criterion.value;
  if (typeof value === 'string') return [value, criterion.id];
  if (Array.isArray(value)) return value.length > 0 ? [...value] : [criterion.id];
  return [criterion.id];
}

/** A plan must be about the request: no attribute class or criterion nobody asked for. */
function coversRequest(plan: CohortPlan, criteria: CohortCriteria): boolean {
  return (
    sameIds(Object.keys(plan.probeTerms), criteria.attributeClasses) &&
    sameIds(
      Object.keys(plan.narrowingTerms),
      criteria.criteria.map((criterion) => criterion.id),
    )
  );
}

/** The same set of ids, in either order: a plan keyed by something else is not this plan. */
function sameIds(got: readonly string[], wanted: readonly string[]): boolean {
  if (got.length !== wanted.length) return false;
  const expected = new Set(wanted);
  return got.every((id) => expected.has(id));
}

/**
 * The first JSON object in a completion.
 *
 * Models wrap JSON in prose and in fences however they are asked not to, and the
 * alternative to tolerating that is a run that fails for a reason nobody watching
 * would call a failure. What is *not* tolerated is the content: whatever comes
 * out of here is parsed against a zod schema, and anything else is a refusal.
 */
function parseJsonObject(text: string): unknown {
  const value = parseJsonValue(text);
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * The first complete JSON value in a completion, object or array.
 *
 * Bounded by the bracket that matches the one it opens with rather than by the last bracket in the
 * text, so a model that follows its answer with a second one, or with prose containing a brace,
 * does not turn a good answer into an unparseable one. Each opening is tried in turn, because the
 * live Router sometimes opens an array it never closes and then answers the asked-for object
 * inside it (SUP-1278) — the object is a complete answer and the stray bracket is not part of it.
 */
function parseJsonValue(text: string): unknown {
  const starts = [text.indexOf('{'), text.indexOf('[')].filter((index) => index >= 0).sort((a, b) => a - b);
  for (const start of starts) {
    const end = matchingBracket(text, start);
    if (end < 0) continue;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // Not a complete value after all; the next opening may begin one.
    }
  }
  return null;
}

/** The index of the bracket closing the one at `start`, or -1 when the text never closes it. */
function matchingBracket(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{' || character === '[') depth += 1;
    else if (character === '}' || character === ']') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * The findings of an extraction completion, however the model wrapped them.
 *
 * Asked for one `{"findings":[...]}`, the live Router answers with that about eleven calls in
 * twelve — and with the bare array of findings, with that object inside an array, with `findings`
 * as a single finding rather than a list, or with one such object per note in a row, for the rest
 * (SUP-1278, measured over the committed corpus three times). Every one of those carries exactly
 * the findings that were asked for, differently wrapped.
 *
 * So the wrapping is unwrapped, under one rule: the findings are every object the completion's
 * JSON holds that is not itself a wrapper around more of them. It is the tolerance
 * `parseJsonValue` already extends to prose and code fences, for the same reason — refusing a
 * batch of ten notes over a missing pair of braces is a failure nobody watching the run would call
 * one, and it costs the cohort ten notes.
 *
 * What is **not** tolerated is the content. Whatever comes out of here goes through
 * `noteFindingsSchema` and then through the checks on the ids it names, and the agent's own
 * `notesRefused` is what reports whatever did not survive them.
 */
function parseFindings(text: string): unknown {
  const findings: unknown[] = [];
  for (const value of jsonValuesIn(text)) findings.push(...findingsIn(value));
  return { findings };
}

/** Every complete JSON value in a completion, in order; a value that does not parse is skipped. */
function* jsonValuesIn(text: string): Generator<unknown> {
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character !== '{' && character !== '[') continue;
    const end = matchingBracket(text, index);
    if (end < 0) continue;
    try {
      const value: unknown = JSON.parse(text.slice(index, end + 1));
      yield value;
      index = end;
    } catch {
      // Not a complete value after all; the next opening inside it may begin one.
    }
  }
}

/**
 * The findings inside a parsed value: a list, a single one, or one nested under `findings`.
 *
 * A finding is recognised by carrying a `noteId`, so that a model which adds a remark of its own
 * beside the answer does not make the batch unparseable. Nothing is accepted on that basis — a
 * `noteId` is all this decides, and what the finding *says* is the schema's to judge next.
 */
function findingsIn(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(findingsIn);
  if (value === null || typeof value !== 'object') return [];
  const nested = (value as { findings?: unknown }).findings;
  if (nested !== undefined) return findingsIn(nested);
  return typeof (value as { noteId?: unknown }).noteId === 'string' ? [value] : [];
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size));
  return batches;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The rails half of an `agent.model.call` span (ADR-010 §8.3).
 *
 * Ids, a hash, a version and an outcome. Never a rail's reason, never what it
 * looked at, never the text it refused: the library's log carries all three and
 * this names the five attributes ADR-010's appendix fixes, so the copy file and
 * `verify` can be written against them.
 */
function guardrailAttributes(guardrails: ModelGuardrails | null): Record<string, string | string[]> {
  if (guardrails === null) return {};
  return {
    'guardrails.version': guardrails.version,
    'guardrails.config_hash': guardrails.configHash,
    'guardrails.outcome': guardrails.outcome,
    'guardrails.input_rails': [...guardrails.inputRails],
    'guardrails.output_rails': [...guardrails.outputRails],
  };
}
