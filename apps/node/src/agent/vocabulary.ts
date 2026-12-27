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
