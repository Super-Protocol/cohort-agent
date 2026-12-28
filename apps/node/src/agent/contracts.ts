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

/**
 * Terms per id, keyed by the id.
 *
 * A record and not a list of `{ id, terms }`, because a model asked to restate an id in a *value*
 * position restates it wrongly: the live Confidential Router answered `criterionId` with a whole
 * criterion line (`"dx.primary eq c50"`) and `attributeClass` with ids from the other list
 * (SUP-1278, measured). As keys the ids are copied from a list rather than composed, and an id
 * that is still wrong is a key this request did not ask for, which `coversRequest` sees.
 */
const termsByIdSchema = z.record(tokenSchema, termsSchema);

export const cohortPlanSchema = z
  .object({
    /**
     * For each requested attribute class, the terms whose absence from every note
     * would mean the Clinic does not record that class. This is how the agent
     * finds out, rather than being told, that biomarker X is not in the records.
     */
    probeTerms: termsByIdSchema,
    /** For each criterion, the terms that narrow the corpus before anything is read. */
    narrowingTerms: termsByIdSchema,
  })
  .strict();

export type CohortPlan = z.infer<typeof cohortPlanSchema>;

/**
 * What the model answered about one note.
 *
 * `value: null` means "this note does not state it", which is a different answer
 * from "it states something that is not in the vocabulary" — the latter is
 * dropped by `parseFindings` and counted, because a value outside the closed
 * vocabulary is exactly what must not become a cohort member silently.
 */
export const extractedFindingSchema = z
  .object({
    noteId: z.string().regex(/^[A-Z]{2,8}-\d{4,8}$/),
    values: z
      .array(z.object({ criterionId: tokenSchema, value: tokenSchema.nullable() }).strict())
      .min(0)
      .max(16),
    /**
     * Numbers the note states, for the criteria this node derives rather than asks for.
     *
     * The second channel exists because the first one asks the wrong question of a quantity: a
     * criterion like `age.band` is a *bucketing* of a number, and a model asked to bucket matches
     * the number to the nearest band label instead of to the band's range (SUP-1280, measured).
     * So the model reports the age as the note writes it — an integer, never a label — and
     * `satisfies` evaluates the criterion over the band `vocabulary.ts` derives from it.
     *
     * `value` is a number and not a token, and that is not an exception to the rule above it: a
     * finding is node-internal state, and what crosses a boundary is built from the criteria it
     * satisfies, never from the number itself.
     */
    facts: z
      .array(z.object({ fact: tokenSchema, value: z.int().nullable() }).strict())
      .min(0)
      .max(16),
    /**
     * Whether this note reports a value for each requested attribute class: one key per class,
     * **keyed by the id**.
     *
     * A list of ids the model writes out is a list it composes, and SUP-1278 measured what that
     * costs — the ids came from the wrong list on every call. A plan's ids became keys for that
     * reason, and these are keys for the same one. Asked for a list, the live Router answered
     * `dx.c34` and `dx.c61` for notes coded C34 and C61: ids formed by analogy from `dx.c50`,
     * which refused three findings in ten. Asked for one key per id it copied all three, every
     * time (SUP-1280, measured before and after).
     */
    attributeClassesPresent: z.record(tokenSchema, z.boolean()),
  })
  .strict();

export type ExtractedFinding = z.infer<typeof extractedFindingSchema>;

export const extractedFindingsSchema = z.object({ findings: z.array(extractedFindingSchema).max(20) }).strict();

/**
 * What the agent keeps from one note, after checking the answer against what it asked.
 *
 * The presence record becomes the list of classes this note reports — only ids the request sent,
 * and with a class a derived criterion supplies decided by the number rather than by the model.
 * A list and not the record, so that reading it cannot answer `constructor` with a function the
 * way indexing an object with a boundary token can (`domainOf`).
 */
export interface NoteFinding {
  readonly noteId: string;
  readonly values: readonly { readonly criterionId: string; readonly value: string | null }[];
  readonly facts: readonly { readonly fact: string; readonly value: number | null }[];
  readonly attributeClassesPresent: readonly string[];
}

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
