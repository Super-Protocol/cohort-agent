import { tokenSchema } from '@cohort-agent/schemas';
import { z } from 'zod';

/**
 * Everything the local agent produces, as types.
 *
 * The scene the storyboard turns on is an agent *deciding* that a laboratory is
 * needed, and the decision has to be a value this application can act on rather
 * than a sentence somebody reads. So every output of the agent in this file is a
 * typed document:
 *
 *  - no field is free text — the one place prose exists in this application is
 *    inside the perimeter, in a note and in a model prompt, and neither is a
 *    field of anything here;
 *  - every string is a boundary token (`tokenSchema`), the same shape the egress
 *    gateway's rule 2 admits, so a value from here cannot fail that rule by being
 *    the wrong *kind* of string;
 *  - the decision itself is an enum, and the next step it implies
 *    (`labRequest`) is typed too.
 *
 * None of these documents crosses a boundary. What crosses is `LabRequest` and
 * `CohortResult` from `@cohort-agent/schemas`, built from an assessment and put
 * through the gateway (ADR-004 item 5).
 */

/** How a criterion compares, mirroring `CriterionOp` on the boundary. */
export const criterionOpSchema = z.enum(['eq', 'in', 'gte', 'lte', 'between']);

/**
 * One probe or narrowing instruction: an attribute class or criterion, and the
 * terms to look for in the notes.
 *
 * Terms are prose fragments ("second-line therapy"), so they are **not** boundary
 * tokens — they are search input for a tool inside the perimeter and never leave
 * it. They are bounded in length and count so that a plan cannot turn into a way
 * to push arbitrary text through the tool loop.
 */
const termsSchema = z.array(z.string().min(2).max(64)).min(1).max(12);

export const cohortPlanSchema = z
  .object({
    /**
     * For each requested attribute class, the terms whose absence from every note
     * would mean the Clinic does not record that class. This is how the agent
     * finds out, rather than being told, that biomarker X is not in the records.
     */
    // The caps are the message schema's: `CohortCriteria` admits 16 attribute
    // classes and 32 criteria, and `coversRequest` requires one entry per requested
    // item, so a tighter cap here would make a larger brief impossible to plan for
    // and force the deterministic fallback with nobody the wiser.
    probes: z
      .array(z.object({ attributeClass: tokenSchema, terms: termsSchema }).strict())
      .min(1)
      .max(16),
    /** For each criterion, the terms that narrow the corpus before anything is read. */
    narrowing: z
      .array(z.object({ criterionId: tokenSchema, terms: termsSchema }).strict())
      .min(1)
      .max(32),
    /** Notes per extraction call. Bounded: a plan may not ask for the whole corpus at once. */
    batchSize: z.int().min(1).max(20),
  })
  .strict();

export type CohortPlan = z.infer<typeof cohortPlanSchema>;

/**
 * What the model read out of one note.
 *
 * `value: null` means "this note does not state it", which is a different answer
 * from "it states something that is not in the vocabulary" — the latter refuses
 * the whole finding in `ClinicAgentService`, and the note is counted in
 * `notesRefused`, because a value outside the closed vocabulary is exactly what
 * must not become a cohort member silently *or* pass for a note that does not
 * match (SUP-1278).
 *
 * `criterionId` and the members of `attributeClassesPresent` are both boundary
 * tokens, so the schema cannot tell one list's id from the other's; the agent
 * checks each against the ids this request actually sent, and an answer about
 * anything else refuses the finding too.
 */
export const noteFindingSchema = z
  .object({
    noteId: z.string().regex(/^[A-Z]{2,8}-\d{4,8}$/),
    values: z
      .array(z.object({ criterionId: tokenSchema, value: tokenSchema.nullable() }).strict())
      .min(0)
      .max(16),
    /** Requested attribute classes this note actually reports a value for. */
    attributeClassesPresent: z.array(tokenSchema).max(16),
  })
  .strict();

export type NoteFinding = z.infer<typeof noteFindingSchema>;

export const noteFindingsSchema = z.object({ findings: z.array(noteFindingSchema).max(20) }).strict();

/** Coverage of one requested attribute class across the notes that were read. */
export interface AttributeClassCoverage {
  readonly attributeClass: string;
  /** Notes that reported a value for it. */
  readonly notesReporting: number;
  readonly covered: boolean;
}

/** How many candidates each criterion removed, as a share of those still standing. */
export interface CriterionDropout {
  readonly criterionId: string;
  /** Exact share. The egress gateway is what turns it into a range (ADR-004 item 3). */
  readonly share: number;
}

export type CohortDecision = 'answerable' | 'needs-lab' | 'not-answerable';

/**
 * The agent's conclusion. Typed session state, consumed by the dashboard and by
 * the node's own next step; never a field of anything that crosses the boundary
 * (SUP-1245 review, `apps/dashboard/src/lib/session.ts`).
 */
export interface CohortAssessment {
  readonly datasetId: string;
  readonly exchangeHash: string;
  /** Notes in the dataset, as `list_cohort_candidates` reported it. */
  readonly notesConsidered: number;
  /** Notes the agent read in full. */
  readonly notesRead: number;
  /** Notes whose extraction the vocabulary refused; they never join the cohort. */
  readonly notesRefused: number;
  /** True when a tool answer was cut by its limit, which makes the run `not-answerable`. */
  readonly truncated: boolean;
  /** Exact count of notes satisfying every answerable criterion. Bounded on egress. */
  readonly matchingCount: number;
  readonly dropout: readonly CriterionDropout[];
  readonly coverage: readonly AttributeClassCoverage[];
  /** Requested attribute classes no note reports. Empty means the Clinic can answer alone. */
  readonly missingAttributeClasses: readonly string[];
  readonly decision: CohortDecision;
  /**
   * Span id of this assessment's `agent.conclusion` receipt. Added by
   * `ClinicAgentService` when it writes that receipt, not by `assembleAssessment`.
   *
   * What a `CohortResult` built from it cites in `provenance.receiptSpanIds`: the published schema
   * requires at least one, and the right one is the step the number came out of — a reader
   * checking the result is pointed at the receipt that recorded the decision rather than at
   * nothing.
   */
  readonly conclusionSpanId: string;
  /** Present exactly when `decision` is `needs-lab`: the class a laboratory must supply. */
  readonly labRequest?: { readonly attributeClass: string };
}

/** What Pharma makes of a `CohortResult` it received. Typed, like everything else here. */
export interface FeasibilityVerdict {
  readonly studyId: string;
  readonly exchangeHash: string;
  readonly verdict: 'feasible' | 'suppressed' | 'below-target';
  /** The range as it arrived, or nothing when the count was suppressed. */
  readonly cohortSize?: { readonly low: number; readonly high: number; readonly width: number };
  /** `k` the sender suppressed below, when it did. */
  readonly suppressedBelow?: number;
  readonly dropout: readonly { readonly criterionId: string; readonly low: number; readonly high: number }[];
  readonly provenance: { readonly policyHash: string; readonly psiResultHash?: string };
}
