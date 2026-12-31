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
 * Values each criterion may take, so an extraction can be checked against its own criterion.
 *
 * A `Map` and not an object literal, and `domainOf` and not an index: a criterion id is a
 * **boundary token**, which admits `constructor` among other inherited member names, and
 * `{}['constructor'].includes` is not a function. An object literal here would turn a peer's
 * choice of criterion id into a thrown `TypeError` in the middle of an assessment.
 */
const DOMAINS = new Map<string, readonly string[]>([
  ['dx.primary', ['c50', 'c34', 'c18', 'c61']],
  ['age.band', ['35-44', '45-54', '55-64', '65-74']],
  ['therapy.line', ['first', 'second', 'third']],
]);

/** The closed domain of a criterion, or `undefined` for one this build declares none for. */
export function domainOf(criterionId: string): readonly string[] | undefined {
  return DOMAINS.get(criterionId);
}

/**
 * Criteria whose vocabulary members are bands over a whole number a note states.
 *
 * Separated from `DOMAINS` because of what it changes about the asking. `age.band` is the one
 * criterion here whose answer is not in the note: the note says `Age / sex 53 / M`, and `45-54` is
 * the result of putting 53 in a band. The live Confidential Router does that unreliably — it
 * answered 53 as `55-64`, 42 as `45-54` and 63 as `65-74`, consistently enough to move the cohort
 * and never the same way twice (SUP-1278) — and there is no reason it should have been asked:
 * which band a number falls in is arithmetic, and the whole premise of this agent is that the
 * model reads prose while the arithmetic is computed where a reviewer can check it
 * (docs/local-agent.md §2). So the model is asked for the number the note states, and
 * {@link normaliseValue} puts it in its band.
 *
 * A `Map` for the same reason as `DOMAINS`: a criterion id is a boundary token.
 */
const NUMERIC_BANDS = new Map<string, readonly { low: number; high: number; member: string }[]>([
  [
    'age.band',
    [
      { low: 35, high: 44, member: '35-44' },
      { low: 45, high: 54, member: '45-54' },
      { low: 55, high: 64, member: '55-64' },
      { low: 65, high: 74, member: '65-74' },
    ],
  ],
]);

/** The bands of a criterion whose value is a number a note states, or `undefined` for any other. */
export function bandsOf(criterionId: string): readonly { low: number; high: number; member: string }[] | undefined {
  return NUMERIC_BANDS.get(criterionId);
}

/**
 * The vocabulary member an extracted value stands for.
 *
 * A whole number reported for a banded criterion is put in its band here. Everything else is
 * returned exactly as reported, including a band the model named directly — a model that answers
 * `45-54` has answered a vocabulary member and is not corrected.
 *
 * A number that falls in no band is `null`: the note states an age this request's vocabulary has
 * no member for, which is a fact that cannot satisfy a criterion written in that vocabulary. It is
 * deliberately not treated as an answer this node refuses — the model read the note correctly and
 * the request simply has no band for what it read.
 */
export function normaliseValue(criterionId: string, value: string): string | null {
  const bands = NUMERIC_BANDS.get(criterionId);
  if (bands === undefined || !/^\d{1,3}$/.test(value)) return value;
  const number = Number(value);
  return bands.find((band) => number >= band.low && number <= band.high)?.member ?? null;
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
    const uid = uidOf(entity);
    if (uid?.type === 'Cohort::AttributeClass' && typeof uid.id === 'string') classes.add(uid.id);
  }
  return [...classes].sort();
}

/**
 * The datasets an organization's signed entity set declares, with the attributes
 * Cedar decides on.
 *
 * What the console's data-source screen joins the records server's answer to
 * (ADR-010 §5.3): an operator may bind a dataset only where the set declares a
 * `Cohort::Dataset` for it, because the attribute classes and the `synthetic`
 * flag are attributes of that entity and a boundary written against a dataset it
 * does not declare decides nothing about it. Widening the set is a boundary
 * change, which is an officer's.
 *
 * Read off the entities in force rather than off the pack, for the reason
 * {@link attributeClassesOf} is: an officer who narrowed the classes slot moved
 * these, and a screen reading the start-up copy would offer a dataset against a
 * boundary this node stopped evaluating.
 */
export function declaredDatasetsOf(entities: readonly unknown[]): DeclaredDataset[] {
  const datasets: DeclaredDataset[] = [];
  for (const entity of entities) {
    const uid = uidOf(entity);
    if (uid?.type !== 'Cohort::Dataset' || typeof uid.id !== 'string') continue;
    const attrs = (entity as { attrs?: Record<string, unknown> }).attrs ?? {};
    datasets.push({
      datasetId: uid.id,
      attributeClasses: Array.isArray(attrs.attributeClasses)
        ? attrs.attributeClasses.filter((value): value is string => typeof value === 'string')
        : [],
      // Absent is `false` and not "unknown": the schema types the attribute as
      // required, so an entity that loaded has it, and a dataset a reader was
      // told nothing about must not be rendered as synthetic.
      synthetic: attrs.synthetic === true,
    });
  }
  return datasets.sort((left, right) => left.datasetId.localeCompare(right.datasetId));
}

/** One `Cohort::Dataset` of the entity set, as the console reads it. */
export interface DeclaredDataset {
  readonly datasetId: string;
  readonly attributeClasses: readonly string[];
  readonly synthetic: boolean;
}

/** Cedar writes a uid either plainly or wrapped in `__entity`; both are a uid. */
function uidOf(entity: unknown): { type?: unknown; id?: unknown } | undefined {
  if (entity === null || typeof entity !== 'object') return undefined;
  const raw = (entity as { uid?: Record<string, unknown> }).uid;
  return (raw && '__entity' in raw ? raw.__entity : raw) as { type?: unknown; id?: unknown } | undefined;
}
