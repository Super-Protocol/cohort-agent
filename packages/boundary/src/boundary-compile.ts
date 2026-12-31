import type { EntityJson } from '@cedar-policy/cedar-wasm/nodejs';
import type { BoundarySlot } from '@cohort-agent/schemas';

import { boundarySlotsOf, FORBID_SLOTS, MIN_SAMPLE_SIZE, OUTPUT_KIND } from './boundary-slots.js';
import { CEDAR_ENTITY_TYPES } from './cedar-schema.js';
import { BoundaryError } from './errors.js';
import { atLeasts, comparesContext, equalities, flags, scopeEntity } from './policy-ast.js';
import type { LoadedPolicy, UnverifiedPolicySet } from './policy-set.js';

/**
 * The compiler that writes the boundary sentence back into Cedar — the inverse of
 * `boundarySlotsOf` (ADR-010 §2.2, SUP-1380).
 *
 * `boundarySlotsOf` reads the sentence off the signed set so the console cannot
 * show a boundary the engine does not evaluate. This writes the same sentence in
 * the other direction, so an officer who changes a number on that screen changes
 * exactly the rule the number was read out of and nothing else. The pair has to
 * be exact in both directions, which is what the round-trip property test
 * asserts over every committed set: the slots of a set compile back to a set with
 * the *same meaning hash*, and the slots of a compiled set are the slots it was
 * compiled from.
 *
 * ## The shape is the anchor's, and it is never invented
 *
 * A sentence is six slots; a policy set is six policies with ids, a dataset, two
 * actions and the passport rules. The missing structure comes from the set the
 * officer signed — generation 0 — and from nowhere else: {@link boundaryShapeOf}
 * reads it out of that set and refuses a set whose policies it does not
 * recognise, which is Q19's answer. A hand-written boundary outside these shapes
 * is shown read-only with "edit the files and re-sign" rather than silently
 * rewritten into something it was not.
 *
 * So the console can only move what the sentence has a place for. It cannot add a
 * rule, cannot rename a policy, cannot name a dataset the officer did not sign,
 * and cannot widen the attribute classes past the catalogue the anchor declares.
 */

/** The `psi-cardinality` output kind, which has no slot in the sentence. */
const PSI_OUTPUT_KIND = 'psi-cardinality';

/** Cedar action ids the two permit policies of the committed shape name. */
const ACTIONS = { exchange: 'Exchange', psiRun: 'RunPsi' } as const;

/** What a `@id` and a dataset id may be, before either is written into Cedar text. */
const CEDAR_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * The structural facts of a boundary that the sentence has no slot for.
 *
 * Read from a set rather than configured, because every one of them is something
 * the officer signed: which dataset the rules are about, what each rule is
 * called, and which attribute classes exist at all.
 */
export interface BoundaryShape {
  readonly organization: string;
  /** The `Cohort::Dataset::"<id>"` both permit policies name. */
  readonly datasetId: string;
  /** The `@id` of each policy of the sentence, by the part it plays in it. */
  readonly policyIds: {
    readonly exchange: string;
    readonly psiRun?: string;
    readonly rawRecords?: string;
    readonly freeText?: string;
    readonly passportCeiling?: string;
    readonly passportFloor?: string;
  };
  /**
   * The attribute-class catalogue the anchor declares, each entity verbatim.
   *
   * Carried whole — `sensitivity` and all — so that narrowing the classes slot
   * and widening it again inside the catalogue is lossless. Widening *past* the
   * catalogue is refused: which classes exist is a fact about the dataset that
   * the officer signed, not a value an operator types.
   */
  readonly classes: readonly EntityJson[];
  /** The dataset entity, whose `attributeClasses` the classes slot narrows. */
  readonly dataset: EntityJson;
  /** Every other entity of the anchor — organizations and agents — verbatim. */
  readonly otherEntities: readonly EntityJson[];
}

/** The two files of a policy set that the console can move, as text. */
export interface CompiledBoundary {
  /** `boundary.cedar`, with one policy per part of the sentence. */
  readonly cedar: string;
  /** `entities.json`, the anchor's entities with the classes slot applied. */
  readonly entities: string;
}

/**
 * Read a set's structural facts, or answer `undefined` for a set this compiler
 * must not rewrite.
 *
 * Every policy has to be one the sentence accounts for. A set with a seventh rule
 * would otherwise compile to a set without it — a boundary the console silently
 * widened — which is the one failure mode a compiler like this has.
 */
export function boundaryShapeOf(args: {
  set: Pick<UnverifiedPolicySet, 'organization' | 'policies'>;
  entities: readonly EntityJson[];
}): BoundaryShape | undefined {
  // The dataset is the one the permits name, and not the only one declared: a
  // laboratory's entity set declares its own assays beside the cohort dataset its
  // boundary is written about (`policies/lab-a/entities.json`). What the sentence
  // is about is what the rules point at.
  const named = new Set(
    args.set.policies
      .filter((policy) => policy.effect === 'permit')
      .map((policy) => {
        const resource = scopeEntity(policy, 'resource');
        return resource?.type === CEDAR_ENTITY_TYPES.dataset ? resource.id : '';
      }),
  );
  const datasetId = [...named][0];
  if (named.size !== 1 || datasetId === undefined || datasetId === '' || !CEDAR_TOKEN.test(datasetId)) {
    return undefined;
  }
  const dataset = args.entities.find(
    (entity) => uidOf(entity)?.type === CEDAR_ENTITY_TYPES.dataset && uidOf(entity)?.id === datasetId,
  );
  if (dataset === undefined) return undefined;

  const policyIds: { -readonly [K in keyof BoundaryShape['policyIds']]: BoundaryShape['policyIds'][K] } = {
    exchange: '',
  };
  for (const policy of args.set.policies) {
    if (!CEDAR_TOKEN.test(policy.id)) return undefined;
    const part = partOf(policy, datasetId);
    if (part === undefined) return undefined;
    if (policyIds[part] !== undefined && policyIds[part] !== '') return undefined;
    policyIds[part] = policy.id;
  }
  if (policyIds.exchange === '') return undefined;

  /* One number in the sentence means one floor in the set. `boundarySlotsOf`
     reports the **lowest** `minSampleSize >= n` of any permit, and `boundaryOf`
     writes the slot's value into every permit it writes — so a set whose PSI run
     carries a stricter floor than its exchange would be silently widened to the
     lower one on any apply, with nothing in the diff, the preview or the history
     to show it. Such a set is outside the shapes the sentence can describe and is
     shown read-only, which is Q19's answer for every other shape too. */
  const floors = new Set(
    args.set.policies
      .filter((policy) => policy.effect === 'permit')
      .flatMap((policy) => atLeasts(policy, MIN_SAMPLE_SIZE)),
  );
  if (floors.size > 1) return undefined;

  return {
    organization: args.set.organization,
    datasetId,
    policyIds,
    classes: args.entities.filter((entity) => uidOf(entity)?.type === CEDAR_ENTITY_TYPES.attributeClass),
    dataset,
    otherEntities: args.entities.filter((entity) => {
      const uid = uidOf(entity);
      if (uid === undefined) return true;
      if (uid.type === CEDAR_ENTITY_TYPES.attributeClass) return false;
      return !(uid.type === CEDAR_ENTITY_TYPES.dataset && uid.id === datasetId);
    }),
  };
}

/**
 * Which part of the sentence a policy is, or `undefined` for one that is none of
 * them.
 *
 * Read off the AST, never off the id: the committed sets name their rules
 * `<organization>-aggregates` and a set written by hand may name them anything,
 * and a compiler that matched on a name would rewrite a rule whose name it
 * recognised and whose meaning it did not.
 */
function partOf(policy: LoadedPolicy, datasetId: string): keyof BoundaryShape['policyIds'] | undefined {
  if (policy.effect === 'permit') {
    const resource = scopeEntity(policy, 'resource');
    const action = scopeEntity(policy, 'action');
    if (resource?.type !== CEDAR_ENTITY_TYPES.dataset || resource.id !== datasetId) return undefined;
    if (action?.type !== `${namespaceOf()}::Action`) return undefined;
    if (action.id === ACTIONS.exchange) {
      // The permit the first two slots are read out of: it names output kinds the
      // sentence has a place for, and never `psi-cardinality`.
      const kinds = equalities(policy, OUTPUT_KIND);
      return kinds.every((kind) => kind === 'aggregate' || kind === 'range') ? 'exchange' : undefined;
    }
    if (action.id === ACTIONS.psiRun) {
      return equalities(policy, OUTPUT_KIND).join('|') === PSI_OUTPUT_KIND ? 'psiRun' : undefined;
    }
    return undefined;
  }

  const forbidden = flags(policy);
  for (const { id, attribute } of FORBID_SLOTS) {
    if (forbidden.join('|') === attribute) return id === 'raw' ? 'rawRecords' : 'freeText';
  }
  if (comparesContext(policy, MIN_SAMPLE_SIZE, '>', 'passportKMax')) return 'passportCeiling';
  if (comparesContext(policy, MIN_SAMPLE_SIZE, '<', 'passportKMin')) return 'passportFloor';
  return undefined;
}

/**
 * Write a boundary: the sentence's slots and the officer's own summaries, into
 * the Cedar the engine evaluates and the entity set it evaluates against.
 *
 * The summaries are the officer's and are never authored here. `@summary` is part
 * of Cedar's AST, so the line travels under the same meaning hash as the rule it
 * describes (`policy-set.ts`) — which is exactly why a node that paraphrased one
 * would be signing a reading nobody wrote. A summary missing for a policy the
 * slots require is a refusal, not a blank.
 */
export function boundaryOf(args: {
  shape: BoundaryShape;
  slots: readonly BoundarySlot[];
  /** `policyId -> @summary`, one for every policy the slots make this write. */
  summaries: Readonly<Record<string, string>>;
}): CompiledBoundary {
  const { shape } = args;
  const slot = (id: string): BoundarySlot | undefined => args.slots.find((candidate) => candidate.id === id);

  const kinds = (['aggregate', 'range'] as const).filter((id) => slot(id) !== undefined);
  if (kinds.length === 0) {
    throw new BoundaryError(
      'boundary-compile',
      'a boundary that permits neither aggregates nor ranges is not a narrowing of this sentence: it is a set with no permit, which the officer writes and signs out of band',
    );
  }

  const minimum = minimumOf(slot('minimum'));
  const classes = classesOf(shape, slot('classes'));

  const statements: string[] = [
    permitStatement({
      shape,
      id: shape.policyIds.exchange,
      summary: summaryOf(args.summaries, shape.policyIds.exchange),
      action: ACTIONS.exchange,
      kinds,
      minimum,
      // The classes rule is `resource.attributeClasses.containsAll(context.attributeClasses)`:
      // it is in the policy whenever the sentence has a classes slot, and what the
      // slot moves is the dataset entity's own list.
      constrainsClasses: slot('classes') !== undefined,
    }),
  ];
  if (shape.policyIds.psiRun !== undefined) {
    statements.push(
      permitStatement({
        shape,
        id: shape.policyIds.psiRun,
        summary: summaryOf(args.summaries, shape.policyIds.psiRun),
        action: ACTIONS.psiRun,
        kinds: [PSI_OUTPUT_KIND],
        minimum,
        constrainsClasses: slot('classes') !== undefined,
      }),
    );
  }
  for (const { id, attribute, policyId } of [
    { id: 'raw', attribute: 'rawRecords', policyId: shape.policyIds.rawRecords },
    { id: 'free-text', attribute: 'freeText', policyId: shape.policyIds.freeText },
  ] as const) {
    if (policyId === undefined) continue;
    /* A `forbid` the officer signed is never dropped by a slot going missing.
       Leaving these two out of the sentence would compile to a set that permits
       raw records and free text to leave the perimeter — the one widening this
       whole application exists to make impossible, arrived at by *omission*, with
       no diff line and nothing on the review screen to see. Narrowing is an
       officer's change; removing a `forbid` is a set they write and sign out of
       band. */
    if (slot(id) === undefined) {
      throw new BoundaryError(
        'boundary-compile',
        `the sentence leaves out ${id}, and ${policyId} forbids context.${attribute} in the set this organization's officer signed: a boundary that stops forbidding something is a set the officer writes and signs out of band, not a slot the console drops`,
      );
    }
    statements.push(forbidStatement(policyId, summaryOf(args.summaries, policyId), `context.${attribute}`));
  }
  // The passport rules carry no slot and are never moved: the scope a passport
  // granted bounds what may be acted on whatever the officer sets the floor to,
  // and a console that could drop them would be a console that could act above a
  // ceiling somebody else delegated (ADR-005 item 2).
  if (shape.policyIds.passportCeiling !== undefined) {
    statements.push(
      forbidStatement(
        shape.policyIds.passportCeiling,
        summaryOf(args.summaries, shape.policyIds.passportCeiling),
        `context.${MIN_SAMPLE_SIZE} > context.passportKMax`,
      ),
    );
  }
  if (shape.policyIds.passportFloor !== undefined) {
    statements.push(
      forbidStatement(
        shape.policyIds.passportFloor,
        summaryOf(args.summaries, shape.policyIds.passportFloor),
        `context.${MIN_SAMPLE_SIZE} < context.passportKMin`,
      ),
    );
  }

  return {
    cedar: `${header(shape.organization)}\n${statements.join('\n')}`,
    entities: `${JSON.stringify(ordered([...shape.otherEntities, ...classes.entities, datasetWith(shape.dataset, classes.names)]), null, 2)}\n`,
  };
}

/**
 * The slots a compiled boundary reads back as, for the round trip and for the
 * preview screen.
 *
 * The `classes` slot of `boundarySlotsOf` is the organization's declared classes,
 * which are entities rather than policies, so reading a compiled set back needs
 * both halves — which is what this pairs.
 */
export function compiledSlotsOf(args: {
  set: Pick<UnverifiedPolicySet, 'policies'>;
  entities: readonly EntityJson[];
}): BoundarySlot[] {
  const classes = args.entities
    .filter((entity) => uidOf(entity)?.type === CEDAR_ENTITY_TYPES.attributeClass)
    .map((entity) => uidOf(entity)?.id ?? '')
    .filter((id) => id !== '')
    .sort();
  return boundarySlotsOf({ set: args.set, attributeClasses: classes });
}

/** The floor, as a whole number. */
function minimumOf(slot: BoundarySlot | undefined): number | undefined {
  if (slot === undefined) return undefined;
  const value = Number(slot.value);
  if (!Number.isInteger(value) || value < 1) {
    throw new BoundaryError('boundary-compile', `"${slot.value}" is not a whole number of people`);
  }
  return value;
}

/**
 * The attribute classes the compiled set declares: the slot's list, held to the
 * catalogue the anchor signed.
 *
 * Narrowing is an officer's change like any other. Widening past the catalogue is
 * refused by name, because which classes a dataset holds is a fact about the
 * dataset — the same reason a proposal naming a class the entity set lacks is
 * refused today (`ConsoleService.proposeBoundaryChange`).
 */
function classesOf(
  shape: BoundaryShape,
  slot: BoundarySlot | undefined,
): { entities: readonly EntityJson[]; names: readonly string[] } {
  if (slot === undefined) {
    return { entities: shape.classes, names: declaredClassesOf(shape) };
  }
  const asked = slot.value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const unique = [...new Set(asked)].sort();
  if (unique.length === 0) {
    throw new BoundaryError(
      'boundary-compile',
      'a boundary over no attribute class at all permits nothing; narrow the classes rather than emptying them',
    );
  }
  const catalogue = new Map(shape.classes.map((entity) => [uidOf(entity)?.id ?? '', entity]));
  const unknown = unique.filter((name) => !catalogue.has(name));
  if (unknown.length > 0) {
    throw new BoundaryError(
      'boundary-compile',
      `${unknown.join(', ')}: not an attribute class this organization's officer-signed entity set declares`,
    );
  }
  return { entities: unique.map((name) => catalogue.get(name) as EntityJson), names: unique };
}

function declaredClassesOf(shape: BoundaryShape): readonly string[] {
  return shape.classes
    .map((entity) => uidOf(entity)?.id ?? '')
    .filter((id) => id !== '')
    .sort();
}

/**
 * The entity set in one stable order: by Cedar type, then by id.
 *
 * The order the five committed sets are written in, and the order a diff of two
 * generations is readable in. Nothing depends on it — `entities.json` is hashed
 * by the file manifest and canonicalised by the engine's own store — but a set
 * whose order moved on every apply would make every change history entry look
 * like a change to the whole entity set.
 */
function ordered(entities: readonly EntityJson[]): EntityJson[] {
  return [...entities].sort((left, right) => {
    const a = uidOf(left);
    const b = uidOf(right);
    if (a === undefined || b === undefined) return 0;
    if (a.type !== b.type) return a.type < b.type ? -1 : 1;
    return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
  });
}

/** The dataset entity with the classes slot's list as its `attributeClasses`. */
function datasetWith(dataset: EntityJson, classes: readonly string[]): EntityJson {
  return { ...dataset, attrs: { ...dataset.attrs, attributeClasses: [...classes] } } as EntityJson;
}

function summaryOf(summaries: Readonly<Record<string, string>>, policyId: string): string {
  const summary = Object.hasOwn(summaries, policyId) ? summaries[policyId] : undefined;
  if (summary === undefined || summary.trim() === '') {
    throw new BoundaryError(
      'boundary-compile',
      `no @summary for ${policyId}: the summary is the officer's own reading of the rule and travels under the same meaning hash, so nothing here writes one`,
    );
  }
  if (/[\r\n]/.test(summary)) {
    throw new BoundaryError('boundary-compile', `the @summary of ${policyId} spans more than one line`);
  }
  return summary;
}

function permitStatement(args: {
  shape: BoundaryShape;
  id: string;
  summary: string;
  action: string;
  kinds: readonly string[];
  minimum: number | undefined;
  constrainsClasses: boolean;
}): string {
  const whens: string[] = [args.kinds.map((kind) => `context.${OUTPUT_KIND} == ${quote(kind)}`).join(' || ')];
  const conjuncts = [
    ...(args.minimum === undefined ? [] : [`context.${MIN_SAMPLE_SIZE} >= ${args.minimum}`]),
    ...(args.constrainsClasses ? ['resource.attributeClasses.containsAll(context.attributeClasses)'] : []),
  ];
  if (conjuncts.length > 0) whens.push(conjuncts.join(' &&\n  '));

  return [
    `@id(${quote(args.id)})`,
    `@summary(${quote(args.summary)})`,
    'permit (',
    '  principal,',
    `  action == ${namespaceOf()}::Action::${quote(args.action)},`,
    `  resource == ${CEDAR_ENTITY_TYPES.dataset}::${quote(args.shape.datasetId)}`,
    `) ${whens.map((when) => `when {\n  ${when}\n}`).join(' ')};`,
    '',
  ].join('\n');
}

function forbidStatement(id: string, summary: string, condition: string): string {
  return [
    `@id(${quote(id)})`,
    `@summary(${quote(summary)})`,
    `forbid (principal, action, resource) when { ${condition} };`,
    '',
  ].join('\n');
}

/**
 * The comment at the top of the file.
 *
 * Not in the AST and therefore not in the meaning hash, which is what lets the
 * node write one at all: a sentence this process composed must not be able to
 * move a hash a peer compares. It says what the file is and who moved it, and it
 * names no person — the record of who authorized the change is the receipt, and
 * the receipt carries a subject hash (ADR-010 §2.3).
 */
function header(organization: string): string {
  return [
    `// Boundary of ${organization}, compiled by the node from the operator console's`,
    "// sentence on an officer's authorized request (ADR-010 §2.2).",
    '//',
    '// Every policy carries the @summary("…") annotation the officer wrote for it.',
    '// Nothing here is paraphrased: the summary is part of the Cedar AST and travels',
    '// under the same meaning hash as the rule it describes.',
    '',
  ].join('\n');
}

/** A Cedar string literal. The language escapes `\` and `"` and nothing else. */
function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

function namespaceOf(): string {
  return CEDAR_ENTITY_TYPES.dataset.split('::')[0] as string;
}

/** Cedar writes a uid either plainly or wrapped in `__entity`; both are a uid. */
function uidOf(entity: EntityJson): { type: string; id: string } | undefined {
  const raw = (entity as { uid?: Record<string, unknown> }).uid;
  const uid = (raw && '__entity' in raw ? raw.__entity : raw) as { type?: unknown; id?: unknown } | undefined;
  return typeof uid?.type === 'string' && typeof uid.id === 'string' ? { type: uid.type, id: uid.id } : undefined;
}

export { uidOf as boundaryEntityUidOf };
