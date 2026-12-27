import { roundCount } from '@cohort-agent/egress';
import type { CohortCriteria } from '@cohort-agent/schemas';

import type {
  AttributeClassCoverage,
  CohortAssessment,
  CohortDecision,
  CriterionDropout,
  NoteFinding,
} from './contracts.js';
import { CRITERION_DOMAINS } from './vocabulary.js';

/**
 * Turning findings into a conclusion. Pure, and deliberately so: the model's part
 * of this agent ends with a typed finding per note, and everything after that —
 * which notes match, what each criterion removed, which attribute class nobody
 * reported, and therefore whether a laboratory is needed — is arithmetic a
 * reviewer can check and a test can pin down.
 *
 * That split is the answer to "can you trust an agent at a privacy boundary": the
 * model reads prose and reports vocabulary members; the decision is computed.
 */

/** Whether a finding satisfies one criterion. `null` — not stated — never satisfies. */
export function satisfies(criterion: CohortCriteria['criteria'][number], finding: NoteFinding): boolean {
  const entry = finding.values.find((value) => value.criterionId === criterion.id);
  const value = entry?.value ?? null;
  if (value === null) return false;

  // A value outside the criterion's closed domain is not a near miss, it is an
  // answer this node does not accept; `parseFindings` has already dropped it, and
  // this is the second gate on the same rule.
  const domain = CRITERION_DOMAINS[criterion.id];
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
  readonly findings: readonly NoteFinding[];
  /**
   * For each requested attribute class, the notes the corpus-wide probe matched.
   *
   * A probe is a substring search, so it cannot tell a report from its negation —
   * "no specialist receptor assays were requested" matches a probe for a receptor
   * assay. Coverage is therefore decided by what the **reading** found, and a
   * probe hit only settles a class on a note the reading never looked at: a note
   * the narrowing skipped is a note whose content nobody has an opinion about.
   */
  readonly probeMatches: Readonly<Record<string, readonly string[]>>;
}

export function assembleAssessment(args: AssembleArgs): CohortAssessment {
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
    const probedUnread = (args.probeMatches[attributeClass] ?? []).filter((noteId) => !read.has(noteId)).length;
    return { attributeClass, notesReporting, covered: notesReporting > 0 || probedUnread > 0 };
  });

  const missingAttributeClasses = coverage
    .filter((entry) => !entry.covered)
    .map((entry) => entry.attributeClass)
    .sort();

  const decision = decide(read.size, missingAttributeClasses);

  return {
    datasetId: args.datasetId,
    exchangeHash: args.exchangeHash,
    notesConsidered: args.notesConsidered,
    notesRead: read.size,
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

function decide(notesRead: number, missing: readonly string[]): CohortDecision {
  if (notesRead === 0) return 'not-answerable';
  return missing.length > 0 ? 'needs-lab' : 'answerable';
}

/**
 * The bucket a count falls into, written the way a range reads on the boundary.
 *
 * A receipt may not carry the exact count — the session bundle is publishable by
 * construction (ADR-006) — so the `agent.conclusion` span records this instead,
 * the same way `psi.input_size_self_bucket` does for a set size. It is the
 * gateway's own `roundCount`, not a second implementation of it: a receipt that
 * bucketed differently from the message beside it would be worse than no receipt.
 */
export function countBucket(count: number, k: number, width: number): string {
  if (count < k) return `suppressed:<${k}`;
  const bucket = roundCount(count, width);
  return `${bucket.low}-${bucket.high}`;
}
