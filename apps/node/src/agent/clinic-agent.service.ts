import { sha256OfJson, sha256OfText } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { CohortCriteria, LabRequest } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { assembleAssessment, countBand } from './cohort.js';
import {
  type CohortAssessment,
  type CohortPlan,
  cohortPlanSchema,
  type NoteFinding,
  noteFindingsSchema,
} from './contracts.js';
import { MODEL, type ModelPort } from './model/model.port.js';
import {
  EXTRACTION_SYSTEM_PROMPT,
  extractionUserPrompt,
  PLANNING_SYSTEM_PROMPT,
  planningUserPrompt,
} from './prompts.js';
import { RECORDS, type RecordsPort } from './records.client.js';
import { domainOf } from './vocabulary.js';

/** The narrowing and probe calls ask for at most this many notes at a time. */
const TOOL_LIMIT = 500;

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
 *     model reports vocabulary members per note; `assembleAssessment` computes
 *     the count, the dropout and the coverage, and the coverage is what decides
 *     whether a laboratory is needed.
 */
@Injectable()
export class ClinicAgentService {
  readonly #logger = new Logger(ClinicAgentService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(MODEL) private readonly model: ModelPort,
    @Inject(RECORDS) private readonly records: RecordsPort,
  ) {}

  async assess(criteria: CohortCriteria): Promise<CohortAssessment> {
    const datasetId = this.config.boundary.datasetId;
    if (datasetId === null) {
      throw new Error('this organization holds no dataset; there is nothing for a local agent to read');
    }

    const plan = await this.#plan(criteria);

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
    for (const probe of plan.probes) {
      const result = await this.#tool('list_cohort_candidates', { terms: probe.terms, limit: TOOL_LIMIT }, () =>
        this.records.listCohortCandidates(probe.terms, TOOL_LIMIT),
      );
      probeMatches.set(
        probe.attributeClass,
        result.candidates.map((candidate) => candidate.noteId),
      );
      notesConsidered = Math.max(notesConsidered, result.noteCount);
      truncated ||= result.truncated;
    }

    // 2. Narrow, then read. The union of the plan's narrowing terms: a criterion is
    //    decided by extraction, so narrowing only bounds how much is read, and a
    //    narrowing that is too tight shows up as `notesRead < notesConsidered`
    //    rather than as a count that is quietly short.
    const narrowingTerms = [...new Set(plan.narrowing.flatMap((entry) => entry.terms))];
    const candidates = await this.#tool('list_cohort_candidates', { terms: narrowingTerms, limit: TOOL_LIMIT }, () =>
      this.records.listCohortCandidates(narrowingTerms, TOOL_LIMIT),
    );
    notesConsidered = Math.max(notesConsidered, candidates.noteCount);
    truncated ||= candidates.truncated;

    const notes: { noteId: string; text: string }[] = [];
    for (const candidate of candidates.candidates) {
      const note = await this.#tool('read_note', { noteId: candidate.noteId }, () =>
        this.records.readNote(candidate.noteId),
      );
      if (note.found && note.text !== undefined) notes.push({ noteId: candidate.noteId, text: note.text });
    }

    // 3. Extract in batches, and count what the vocabulary refused.
    const criterionIds = criteria.criteria.map((criterion) => criterion.id);
    const findings: NoteFinding[] = [];
    let refused = 0;
    for (const batch of chunk(notes, plan.batchSize)) {
      const extracted = await this.#extract(batch, criterionIds, criteria.attributeClasses);
      findings.push(...extracted.findings);
      refused += extracted.refused;
    }

    const assessment = assembleAssessment({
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
    const conclusionSpanId = this.receipts.emit({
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
    args: { cohortHandle: string; passportChain: readonly string[] },
  ): LabRequest {
    if (assessment.labRequest === undefined) {
      throw new Error(`the assessment for ${assessment.exchangeHash} does not ask for a laboratory`);
    }
    return {
      messageType: 'LabRequest',
      exchangeHash: assessment.exchangeHash,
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
  async #complete(request: { system: string; user: string }): Promise<string> {
    const facts = await this.model.endpoint();
    const completion = await this.model.complete(request);
    this.receipts.emit({
      name: SPAN.agentModelCall,
      attributes: {
        'model.endpoint_host': facts.host,
        'model.evidence_digest': facts.evidenceDigest,
        'model.signer_binding': facts.signerHardwareBound ? 'hardware-bound' : 'not-hardware-bound',
        'model.name': facts.model,
        'prompt.hash': completion.promptHash,
        'completion.hash': completion.completionHash,
      },
    });
    return completion.text;
  }

  async #tool<T>(tool: string, args: Record<string, unknown>, call: () => Promise<T>): Promise<T> {
    const result = await call();
    this.receipts.emit({
      name: SPAN.agentToolCall,
      attributes: {
        'agent.tool': tool,
        'agent.tool_arguments_hash': await sha256OfJson(args as never),
        'agent.tool_result_hash': await sha256OfText(JSON.stringify(result)),
      },
    });
    return result;
  }

  async #plan(criteria: CohortCriteria): Promise<CohortPlan> {
    const attributeClasses = this.config.attributeClasses;
    let plan = fallbackPlan(criteria);
    let source: 'model' | 'fallback' = 'fallback';

    try {
      const completion = await this.#complete({
        system: PLANNING_SYSTEM_PROMPT,
        user: planningUserPrompt(criteria, attributeClasses),
      });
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

    this.receipts.emit({
      name: SPAN.agentPlan,
      attributes: {
        'agent.plan_source': source,
        'agent.plan_hash': await sha256OfJson(plan as never),
        'agent.criteria_hash': await sha256OfJson(criteria as never),
        'agent.probe_classes': plan.probes.map((probe) => probe.attributeClass),
      },
    });
    return plan;
  }

  async #extract(
    notes: readonly { noteId: string; text: string }[],
    criterionIds: readonly string[],
    attributeClasses: readonly string[],
  ): Promise<{ findings: NoteFinding[]; refused: number }> {
    let text: string;
    try {
      text = await this.#complete({
        system: EXTRACTION_SYSTEM_PROMPT,
        user: extractionUserPrompt({ criterionIds, attributeClasses, notes }),
      });
    } catch (cause) {
      // A batch the model could not read is a batch of refused notes, not a batch
      // of non-matching ones: the count is reported short and `notesRefused` says
      // by how much.
      this.#logger.warn(`a batch of ${notes.length} notes could not be extracted: ${messageOf(cause)}`);
      return { findings: [], refused: notes.length };
    }

    const parsed = noteFindingsSchema.safeParse(parseJsonObject(text));
    if (!parsed.success) {
      this.#logger.warn(`an extraction answer did not match the published shape; ${notes.length} notes refused`);
      return { findings: [], refused: notes.length };
    }

    const asked = new Set(notes.map((note) => note.noteId));
    const findings: NoteFinding[] = [];
    const seen = new Set<string>();
    for (const finding of parsed.data.findings) {
      // A finding about a note that was not in this batch is dropped: the model
      // does not get to add records to a cohort.
      if (!asked.has(finding.noteId) || seen.has(finding.noteId)) continue;
      seen.add(finding.noteId);
      findings.push({
        noteId: finding.noteId,
        values: finding.values.filter(
          (value) => value.value === null || (domainOf(value.criterionId)?.includes(value.value) ?? true),
        ),
        attributeClassesPresent: finding.attributeClassesPresent.filter((id) => attributeClasses.includes(id)),
      });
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
  const probes = criteria.attributeClasses.map((attributeClass) => ({
    attributeClass,
    terms: [attributeClass, attributeClass.replaceAll('.', ' ')],
  }));
  const narrowing = criteria.criteria.map((criterion) => ({
    criterionId: criterion.id,
    terms: termsOf(criterion),
  }));
  return {
    probes: probes.length > 0 ? probes : [{ attributeClass: 'unspecified', terms: ['unspecified'] }],
    narrowing: narrowing.length > 0 ? narrowing : [{ criterionId: 'unspecified', terms: ['unspecified'] }],
    batchSize: 10,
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
  const classes = new Set(criteria.attributeClasses);
  const ids = new Set(criteria.criteria.map((criterion) => criterion.id));
  if (plan.probes.some((probe) => !classes.has(probe.attributeClass))) return false;
  if (plan.narrowing.some((entry) => !ids.has(entry.criterionId))) return false;
  const probed = new Set(plan.probes.map((probe) => probe.attributeClass));
  const narrowed = new Set(plan.narrowing.map((entry) => entry.criterionId));
  return [...classes].every((id) => probed.has(id)) && [...ids].every((id) => narrowed.has(id));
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
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size));
  return batches;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
