import type { CohortCriteria } from '@cohort-agent/schemas';

import type {
  AttributeClassCoverage,
  CohortAssessment,
  CohortDecision,
  CriterionDropout,
  NoteFinding,
} from './contracts.js';
import { bandOf, derivedCriterion, domainOf } from './vocabulary.js';

/**
 * Turning findings into a conclusion. Pure, and deliberately so: the model's part
 * of this agent ends with a typed finding per note, and everything after that —
 * which notes match, what each criterion removed, which attribute class nobody
 * reported, and therefore whether a laboratory is needed — is arithmetic a
 * reviewer can check and a test can pin down.
 *
 * That split is the answer to "can you trust an agent at a privacy boundary": the
 * model reads prose and reports vocabulary members; the decision is computed.
 *
 * `age.band` is where the line between the two moved once: a band is a bucketing of a number the
 * note states, which is arithmetic, so the model reports the number and `valueFor` computes the
 * band (SUP-1280). The same reasoning, one step further in.
 */

/**
 * The value a criterion is judged on: the one the model reported, or the one this node derived.
 *
 * A derived criterion is answered **only** from the fact the note states — a band the model
 * volunteered in `values` is not consulted, because the whole point of deriving it is that the
 * model's own bucketing of a number is what this criterion got wrong (SUP-1280).
 */
function valueFor(criterionId: string, finding: NoteFinding): string | null {
  const derived = derivedCriterion(criterionId);
  if (derived === undefined) {
    return finding.values.find((value) => value.criterionId === criterionId)?.value ?? null;
  }
  const stated = finding.facts.find((entry) => entry.fact === derived.fact)?.value ?? null;
  // A number no band covers is not a near miss: it derives nothing, which is the same answer as
  // a note that states no number at all.
  return stated === null ? null : (bandOf(derived, stated) ?? null);
}

/** Whether a finding satisfies one criterion. `null` — not stated — never satisfies. */
export function satisfies(criterion: CohortCriteria['criteria'][number], finding: NoteFinding): boolean {
  const value = valueFor(criterion.id, finding);
  if (value === null) return false;

  // A value outside the criterion's closed domain is not a near miss, it is an
  // answer this node does not accept; `parseFindings` has already dropped it, and
  // this is the second gate on the same rule. A derived value is in the domain by
  // construction — the bands and the labels are one table — and passes it unchanged.
  const domain = domainOf(criterion.id);
  if (domain !== undefined && !domain.includes(value)) return false;

  switch (criterion.op) {
    case 'eq':
      return typeof criterion.value === 'string' && value === criterion.value;
    case 'in':
      return Array.isArray(criterion.value) && criterion.value.includes(value);
    case 'gte':
    case 'lte':
    case 'between': {
      // Only a criterion whose extracted value is a number can be compared as one.
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return false;
      if (criterion.op === 'between' && isRange(criterion.value)) {
        return numeric >= criterion.value.low && numeric <= criterion.value.high;
      }
      if (isRange(criterion.value)) return false;
      const bound = Number(criterion.value);
      if (!Number.isFinite(bound)) return false;
      return criterion.op === 'gte' ? numeric >= bound : numeric <= bound;
    }
    default:
      return false;
  }
}

function isRange(value: unknown): value is { low: number; high: number } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface AssembleArgs {
  readonly datasetId: string;
  readonly exchangeHash: string;
  readonly criteria: CohortCriteria;
  /** Notes in the dataset, as the narrowing tool reported it. */
  readonly notesConsidered: number;
  /** References of the notes that were read, in the order they were read. */
  readonly notesReadIds: readonly string[];
  readonly notesRefused: number;
  /**
   * Whether a tool answer was cut by its limit.
   *
   * `records-mcp` reports it and its own contract says a truncated list must not be read as the
   * whole corpus. A coverage conclusion over a list that was cut is a claim about notes nobody
   * looked at, so it is not drawn at all: the run is `not-answerable` and the count it did reach
   * is reported as what it is.
   */
  readonly truncated: boolean;
  readonly findings: readonly NoteFinding[];
  /**
   * For each requested attribute class, the notes the corpus-wide probe matched.
   *
   * A probe is a substring search, so it cannot tell a report from its negation —
   * "no specialist receptor assays were requested" matches a probe for a receptor
   * assay. Coverage is therefore decided by what the **reading** found, and a
   * probe hit only settles a class on a note the reading never looked at: a note
   * the narrowing skipped is a note whose content nobody has an opinion about.
   *
   * A `Map`, because an attribute class is a boundary token and an object literal
   * indexed with one would answer `constructor` with a function (see `domainOf`).
   */
  readonly probeMatches: ReadonlyMap<string, readonly string[]>;
}

/**
 * The conclusion, minus the one thing arithmetic cannot know.
 *
 * `conclusionSpanId` is a fact about a receipt that does not exist until the step is recorded, so
 * it is not this function's to invent: `ClinicAgentService` adds it when it writes the receipt. A
 * placeholder here would put an empty string into a document whose every string is a boundary
 * token.
 */
export type AssembledAssessment = Omit<CohortAssessment, 'conclusionSpanId'>;

export function assembleAssessment(args: AssembleArgs): AssembledAssessment {
  const { criteria, findings } = args;

  // The funnel, criterion by criterion in the order Pharma asked for them. The
  // order is Pharma's and not ours: a dropout factor means "of those still
  // standing, this is what this criterion removed", and that only has a meaning
  // against a stated order.
  let standing = [...findings];
  const dropout: CriterionDropout[] = [];
  for (const criterion of criteria.criteria) {
    const before = standing.length;
    standing = standing.filter((finding) => satisfies(criterion, finding));
    dropout.push({ criterionId: criterion.id, share: before === 0 ? 0 : (before - standing.length) / before });
  }

  const read = new Set(args.notesReadIds);
  const coverage: AttributeClassCoverage[] = criteria.attributeClasses.map((attributeClass) => {
    const notesReporting = findings.filter((finding) =>
      finding.attributeClassesPresent.includes(attributeClass),
    ).length;
    const probedUnread = (args.probeMatches.get(attributeClass) ?? []).filter((noteId) => !read.has(noteId)).length;
    return {
      attributeClass,
      notesReporting,
      covered: notesReporting >= coverageFloor(read.size) || probedUnread > 0,
    };
  });

  const missingAttributeClasses = coverage
    .filter((entry) => !entry.covered)
    .map((entry) => entry.attributeClass)
    .sort();

  const decision = decide({
    notesRead: read.size,
    extracted: findings.length,
    truncated: args.truncated,
    missing: missingAttributeClasses,
  });

  return {
    datasetId: args.datasetId,
    exchangeHash: args.exchangeHash,
    notesConsidered: args.notesConsidered,
    notesRead: read.size,
    truncated: args.truncated,
    notesRefused: args.notesRefused,
    matchingCount: standing.length,
    dropout,
    coverage,
    missingAttributeClasses,
    decision,
    // `LabRequest` carries exactly one attribute class (architecture 5.1), so the
    // first missing class is the one this request is about; a second one would be
    // a second request, which is SUP-1246's loop and not a different decision.
    ...(decision === 'needs-lab' && missingAttributeClasses[0] !== undefined
      ? { labRequest: { attributeClass: missingAttributeClasses[0] } }
      : {}),
  };
}

/**
 * The decision.
 *
 * `not-answerable` covers the three ways a run can fail to see the records: nothing
 * to read, nothing successfully extracted from what was read, and a tool answer
 * that was cut by its limit. The second is the one that matters most — a model
 * outage refuses every batch, which leaves *every* requested attribute class
 * looking unreported, and a run that then said "needs-lab" would be asking a
 * laboratory for a class the Clinic records perfectly well. A conclusion about
 * coverage needs at least one note somebody actually read, and it needs the list
 * of notes to have been whole.
 */
function decide(args: {
  notesRead: number;
  extracted: number;
  truncated: boolean;
  missing: readonly string[];
}): CohortDecision {
  if (args.notesRead === 0 || args.extracted === 0 || args.truncated) return 'not-answerable';
  return args.missing.length > 0 ? 'needs-lab' : 'answerable';
}

/**
 * What the `agent.conclusion` receipt may say about the cohort count.
 *
 * Not a bucket. A receipt may not carry the exact count — the session bundle is
 * publishable by construction (ADR-006) — and it may not carry a *narrower* range
 * than the one that crossed either: the bucket in the `CohortResult` beside it is
 * the width the handshake admitted, and a receipt grid of this node's own choosing
 * could be finer than that and so disclose more than the message did. The node
 * does not know the admitted width at this point in the run (the responder's
 * admitted scope reaches the A2A session with the passport, SUP-1247), so the
 * span records the one thing that is true under any admitted width: whether the
 * cohort cleared the floor this organization's own policy set delegates.
 *
 * The exact count stays in node session state, which never crosses a boundary and
 * is not part of a bundle.
 */
export function countBand(count: number, k: number): 'below-k' | 'at-or-above-k' {
  return count < k ? 'below-k' : 'at-or-above-k';
}

/**
 * How many notes must report an attribute class before the dataset is held to record it.
 *
 * A share, not one note. "Is this fact in these records" is a question about the dataset, and
 * `notesReporting > 0` made it a question about the most generous reading of a single note:
 * against the live Confidential Router one note in 120 claiming `biomarker.x.presence` present was
 * enough to turn `needs-lab` into `answerable`, and the decision flapped between the two across
 * identical runs (SUP-1278, measured). The extraction prompt now disambiguates the sentence that
 * caused that reading; this is the rule that stops one note deciding it either way.
 *
 * Five per cent separates the two cases by a wide margin and is not a tuned number: in the
 * committed corpus a class the notes genuinely record is reported by 65 to 100 per cent of them
 * (every note states an age, 79 of 120 carry the C50 code), and a class they do not record is
 * reported by none. The floor of one keeps a handful of notes behaving as before, where a share
 * means nothing.
 *
 * `notesReporting` travels in the assessment beside `covered`, so the number behind the verdict is
 * on the node's own screen and not only in this function.
 */
const COVERAGE_MIN_SHARE = 0.05;

function coverageFloor(notesRead: number): number {
  return Math.max(1, Math.ceil(notesRead * COVERAGE_MIN_SHARE));
}
