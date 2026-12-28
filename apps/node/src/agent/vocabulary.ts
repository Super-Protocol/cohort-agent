import type { PolicyVocabulary } from '@cohort-agent/egress';

/**
 * The closed vocabulary of the demonstration.
 *
 * Architecture 5.1 says "every enum is drawn from the vocabulary in the policy
 * set", and `packages/egress` takes a `PolicyVocabulary` for exactly that reason.
 * The signed policy set does **not** carry one yet: the Cedar schema types
 * `purpose` as `String` and has no place for criterion ids or their values, so
 * there is nothing in `policies/<org>/` to read them out of today (SUP-1244 left
 * the loading seam unwired).
 *
 * So this is where they live until the policy set declares them, and it is a
 * committed constant rather than configuration on purpose: it is part of the
 * image, it is covered by the deployment digest, and a node cannot be handed a
 * wider vocabulary by its Secret. Moving it into the signed policy set — a
 * `vocabulary.json` in the manifest, under the officer's signature, with the
 * meaning hash recomputed — is a follow-up, and it changes where this comes from
 * without changing what it is.
 *
 * `attributeClasses` is the one part that is already signed: it is read from the
 * organization's Cedar entity set at start-up (`attributeClassesOf`), which the
 * officer signed as part of the policy set.
 */
export const CRITERION_VOCABULARY = {
  purposes: ['cohort-feasibility'],
  criterionIds: ['dx.primary', 'age.band', 'therapy.line'],
  criterionValues: ['c50', 'c34', 'c18', 'c61', '35-44', '45-54', '55-64', '65-74', 'first', 'second', 'third'],
} as const;

/**
 * A criterion whose value this node computes from a number the note states.
 *
 * `fact` is what the extraction asks for — a quantity, as the note writes it — and the bands are
 * the ranges this vocabulary's labels stand for. Both halves are needed: without the fact there
 * is nothing to compute from, and without the ranges the labels are only strings that happen to
 * look like numbers.
 */
export interface DerivedCriterion {
  readonly criterionId: string;
  /** The fact the model is asked for instead of the criterion's own value. */
  readonly fact: string;
  /** What the fact is, in the words the extraction prompt prints. */
  readonly description: string;
  /**
   * The attribute class a stated fact is evidence for, where this vocabulary names one.
   *
   * Declared, and not inferred from the ids looking alike: an attribute class and a criterion may
   * share a name and are never the same list (SUP-1278). What it is for is coverage. The model is
   * no longer asked for this criterion, so it has nothing to say about whether a note reports the
   * class behind it — and asked anyway it says no, on every note of a corpus that states an age
   * on every note (measured). The node knows better, from the number it asked for.
   */
  readonly attributeClass?: string;
  /** Values of the fact this vocabulary has a label for; one outside them derives nothing. */
  readonly bands: readonly { readonly id: string; readonly low: number; readonly high: number }[];
}

/** Age bands as the policy vocabulary spells them, with the ages each covers. */
const AGE_BANDS = [
  { id: '35-44', low: 35, high: 44 },
  { id: '45-54', low: 45, high: 54 },
  { id: '55-64', low: 55, high: 64 },
  { id: '65-74', low: 65, high: 74 },
] as const;

/**
 * The criteria this build derives rather than asks a model for (SUP-1280).
 *
 * A note states an age as a number — `Age / sex  40 / F` — and asking a model to say which band
 * that number falls in is asking it to do arithmetic in prose. Measured against the live
 * Confidential Router over thirty readings of the committed corpus, it matched an age to the
 * **nearest band label** rather than to the band's range: 40 and 43 came back `45-54`, 51 came
 * back `55-64`, and the cohort landed at 45 or 46 against the corpus's own 47, with `dx.primary`
 * and `therapy.line` exact. Glossing the ranges in the prompt made it worse — the answer stopped
 * being stable between identical runs and the model began inventing criterion ids.
 *
 * Bucketing is the node's half of this design: the model reads prose, the node computes. So the
 * extraction asks for the age as the note states it and `satisfies` evaluates `age.band` over the
 * band this table derives. Pharma's criteria are untouched — they still name `age.band` and its
 * labels; only where the value comes from changed.
 *
 * A `Map`, for the reason `DOMAINS` is one.
 */
const DERIVED = new Map<string, DerivedCriterion>([
  [
    'age.band',
    {
      criterionId: 'age.band',
      fact: 'age',
      description: 'the age in years this note states for the patient, as a whole number',
      attributeClass: 'age.band',
      bands: AGE_BANDS,
    },
  ],
]);

/** How this build answers a criterion it derives, or `undefined` for one the model is asked for. */
export function derivedCriterion(criterionId: string): DerivedCriterion | undefined {
  return DERIVED.get(criterionId);
}

/**
 * The derived criteria among the requested ones, one entry per fact.
 *
 * Deduplicated by fact rather than by criterion: two criteria over the same number — an age band
 * and an age floor — are one thing to read out of a note and must not be asked for twice.
 */
export function derivedCriteriaOf(criterionIds: readonly string[]): DerivedCriterion[] {
  const byFact = new Map<string, DerivedCriterion>();
  for (const criterionId of criterionIds) {
    const derived = DERIVED.get(criterionId);
    if (derived !== undefined && !byFact.has(derived.fact)) byFact.set(derived.fact, derived);
  }
  return [...byFact.values()];
}

/**
 * The label a stated value falls in, or `undefined` for one no band covers.
 *
 * An age of 28 in a vocabulary that starts at 35 is not a near miss to be rounded into the first
 * band: it is a value this vocabulary has no label for, and a criterion over it is simply not
 * satisfied — the same answer a note that states no age at all gets.
 */
export function bandOf(derived: DerivedCriterion, value: number): string | undefined {
  if (!Number.isFinite(value)) return undefined;
  return derived.bands.find((band) => value >= band.low && value <= band.high)?.id;
}

/**
 * Values each criterion may take, so an extraction can be checked against its own criterion.
 *
 * A `Map` and not an object literal, and `domainOf` and not an index: a criterion id is a
 * **boundary token**, which admits `constructor` among other inherited member names, and
 * `{}['constructor'].includes` is not a function. An object literal here would turn a peer's
 * choice of criterion id into a thrown `TypeError` in the middle of an assessment.
 */
const DOMAINS = new Map<string, readonly string[]>([
  ['dx.primary', ['c50', 'c34', 'c18', 'c61']],
  // The one table: the labels are the bands' own ids, so a band added to `AGE_BANDS` cannot end
  // up outside the domain its criterion is checked against.
  ['age.band', AGE_BANDS.map((band) => band.id)],
  ['therapy.line', ['first', 'second', 'third']],
]);

/** The closed domain of a criterion, or `undefined` for one this build declares none for. */
export function domainOf(criterionId: string): readonly string[] | undefined {
  return DOMAINS.get(criterionId);
}

/**
 * The vocabulary the egress gateway checks a message against: the signed
 * attribute classes of this organization plus the committed criterion vocabulary.
 */
export function policyVocabulary(attributeClasses: readonly string[]): PolicyVocabulary {
  return {
    purposes: [...CRITERION_VOCABULARY.purposes],
    attributeClasses: [...attributeClasses],
    criterionIds: [...CRITERION_VOCABULARY.criterionIds],
    criterionValues: [...CRITERION_VOCABULARY.criterionValues],
  };
}

/**
 * The attribute classes an organization's signed entity set declares.
 *
 * Read from the entities rather than from a constant because the Cedar policies
 * are written against these very entities — `resource.attributeClasses.containsAll(...)`
 * in `policies/clinic/boundary.cedar` — so the gateway and the engine agree about
 * what an attribute class is by construction.
 */
export function attributeClassesOf(entities: readonly unknown[]): string[] {
  const classes = new Set<string>();
  for (const entity of entities) {
    if (entity === null || typeof entity !== 'object') continue;
    // Cedar writes a uid either plainly or wrapped in `__entity`; both are a uid.
    const raw = (entity as { uid?: Record<string, unknown> }).uid;
    const uid = (raw && '__entity' in raw ? raw.__entity : raw) as { type?: unknown; id?: unknown } | undefined;
    if (uid?.type === 'Cohort::AttributeClass' && typeof uid.id === 'string') classes.add(uid.id);
  }
  return [...classes].sort();
}
