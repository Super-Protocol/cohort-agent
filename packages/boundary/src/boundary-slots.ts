import type { BoundarySlot } from '@cohort-agent/schemas';

import type { LoadedPolicy, UnverifiedPolicySet } from './policy-set.js';

/**
 * The boundary sentence of the Organization Console, read out of the signed set
 * (SUP-1313, design SUP-1309).
 *
 * The sentence on that screen **is** the policy — "our records may answer
 * aggregate and range questions about these classes, for groups of at least ten
 * people; raw records and free text never leave this perimeter" — so every value
 * in it has to come out of the Cedar the engine evaluates, and not out of a
 * parallel description of it. A console that read a second source would be the one
 * screen in this application where the boundary on display and the boundary in
 * force could disagree.
 *
 * It is read off **Cedar's own JSON form of each policy**, which is the form the
 * meaning hash is taken over (`meaningHash`). Reading the `.cedar` text with a
 * regular expression would have been shorter and would have been a second parser:
 * a comment, a line break or a redundant parenthesis would move what the screen
 * says without moving what the officer signed. The AST moves exactly when the
 * meaning hash does.
 *
 * What it deliberately does not do is interpret. It collects three kinds of fact —
 * `context.<attr> == "<value>"`, `context.<attr> >= <number>` and a `context.<attr>`
 * tested as a flag — and names the policy each one came out of. A policy set whose
 * shape it does not recognise yields fewer slots, and the console renders the
 * sentence with the parts it has rather than a guess for the parts it does not: the
 * Cedar text is beside the sentence on that screen for exactly this reason.
 */

/** The slots the sentence in `BoundarySentence.tsx` interpolates, in reading order. */
export const BOUNDARY_SLOT_IDS = ['aggregate', 'range', 'classes', 'minimum', 'raw', 'free-text'] as const;

export type BoundarySlotId = (typeof BOUNDARY_SLOT_IDS)[number];

/**
 * The context attribute each `forbid` slot is keyed on.
 *
 * The slot carries that attribute as its value rather than a noun, so no English
 * enters the measured node image over a screen that has a glossary of its own
 * (`product.ts`); the console reads the noun for these two ids from there.
 */
const FORBID_SLOTS: ReadonlyArray<{ id: BoundarySlotId; attribute: string }> = [
  { id: 'raw', attribute: 'rawRecords' },
  { id: 'free-text', attribute: 'freeText' },
];

/** The context attribute whose permitted values the first two slots name. */
const OUTPUT_KIND = 'outputKind';
/** The context attribute whose floor the `minimum` slot names. */
const MIN_SAMPLE_SIZE = 'minSampleSize';

export function boundarySlotsOf(args: {
  set: Pick<UnverifiedPolicySet, 'policies'>;
  /**
   * The attribute classes the organization's signed entity set declares — the
   * `classes` slot. They are not in the policies: the rule says
   * `resource.attributeClasses.containsAll(context.attributeClasses)`, so *which*
   * classes exist is a fact about the dataset entity, which the officer signed in
   * the same set (`attributeClassesOf`).
   */
  attributeClasses: readonly string[];
}): BoundarySlot[] {
  const { policies } = args.set;
  const permits = policies.filter((policy) => policy.effect === 'permit');
  const slots: BoundarySlot[] = [];

  // The output kinds this boundary permits. One slot per kind the sentence has a
  // place for, and only for a kind some permit policy actually names: a boundary
  // that stopped permitting ranges must stop saying "range" on the screen.
  for (const id of ['aggregate', 'range'] as const) {
    const source = permits.find((policy) => equalities(policy, OUTPUT_KIND).includes(id));
    if (source !== undefined) slots.push({ id, value: id, effect: 'permit', source: source.id });
  }

  if (args.attributeClasses.length > 0) {
    // Attributed to the policy that requires the request's classes to be a subset
    // of the dataset's, because that is the rule the list constrains. With no such
    // policy the list is not part of any rule on this screen and is left off.
    const source = permits.find((policy) => containsAllOn(policy, 'resource', 'attributeClasses'));
    if (source !== undefined) {
      slots.push({
        id: 'classes',
        value: [...args.attributeClasses].join(', '),
        effect: 'permit',
        source: source.id,
      });
    }
  }

  // The floor, which is the smallest sample any permit allows. The smallest and
  // not the first: several policies may carry a floor — `Exchange` and `RunPsi` do
  // in every set in `policies/` — and the sentence states what the boundary as a
  // whole allows, which is the lowest of them.
  const floors = permits
    .flatMap((policy) => atLeasts(policy, MIN_SAMPLE_SIZE).map((value) => ({ value, source: policy.id })))
    .sort((left, right) => left.value - right.value || (left.source < right.source ? -1 : 1));
  const floor = floors[0];
  if (floor !== undefined) {
    slots.push({ id: 'minimum', value: String(floor.value), effect: 'permit', source: floor.source });
  }

  for (const { id, attribute } of FORBID_SLOTS) {
    const source = policies.find((policy) => policy.effect === 'forbid' && flags(policy).includes(attribute));
    if (source !== undefined) slots.push({ id, value: attribute, effect: 'forbid', source: source.id });
  }

  return slots;
}

/** Every `"value"` some `context.<attr> == "value"` in this policy names. */
function equalities(policy: LoadedPolicy, attribute: string): string[] {
  const found: string[] = [];
  walk(policy, (node) => {
    const equals = binary(node, '==');
    if (equals === undefined) return;
    if (!isContextAttribute(equals.left, attribute)) return;
    const value = literal(equals.right);
    if (typeof value === 'string') found.push(value);
  });
  return found;
}

/** Every `n` some `context.<attr> >= n` in this policy names. */
function atLeasts(policy: LoadedPolicy, attribute: string): number[] {
  const found: number[] = [];
  walk(policy, (node) => {
    const atLeast = binary(node, '>=');
    if (atLeast === undefined) return;
    if (!isContextAttribute(atLeast.left, attribute)) return;
    const value = literal(atLeast.right);
    if (typeof value === 'number' && Number.isInteger(value)) found.push(value);
  });
  return found;
}

/** Every `context.<attr>` this policy tests as a condition of its own. */
function flags(policy: LoadedPolicy): string[] {
  const found: string[] = [];
  for (const condition of conditions(policy)) {
    collectFlags(condition, found);
  }
  return found;
}

/**
 * A `when { context.x }` or a conjunct of one.
 *
 * Only the top of a condition and the branches of `&&` / `||` are flags: a
 * `context.x` that is an operand of a comparison is a value being compared, not a
 * rule about `x`, and reporting it would attribute a `forbid` slot to a policy that
 * never forbids anything.
 */
function collectFlags(node: unknown, into: string[]): void {
  const attribute = contextAttributeName(node);
  if (attribute !== undefined) {
    into.push(attribute);
    return;
  }
  for (const operator of ['&&', '||'] as const) {
    const branch = binary(node, operator);
    if (branch === undefined) continue;
    collectFlags(branch.left, into);
    collectFlags(branch.right, into);
  }
}

/** Whether this policy carries a `<var>.<attr>.containsAll(...)` anywhere. */
function containsAllOn(policy: LoadedPolicy, variable: string, attribute: string): boolean {
  let found = false;
  walk(policy, (node) => {
    const call = binary(node, 'containsAll');
    if (call === undefined) return;
    if (attributeOf(call.left, variable) === attribute) found = true;
  });
  return found;
}

/**
 * The `when` conditions of a policy, under `conditions[].body` in Cedar's JSON
 * form.
 *
 * `unless { … }` is deliberately skipped rather than read. A condition Cedar
 * negates says the opposite of what it looks like, so
 * `permit … when { context.outputKind == "aggregate" } unless { context.outputKind == "range" }`
 * would otherwise put a `range` chip on a screen whose policy excludes exactly
 * that, and `forbid … unless { context.rawRecords }` would say raw records never
 * leave a perimeter whose policy forbids everything *but* them. Reading an
 * `unless` properly means inverting every fact under it, which is a second
 * meaning of each shape; leaving it out costs a slot, which the sentence renders
 * as absent with the Cedar text beside it.
 */
function conditions(policy: LoadedPolicy): unknown[] {
  const ast = policy.ast;
  if (ast === null || typeof ast !== 'object') return [];
  const list = (ast as { conditions?: unknown }).conditions;
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry) => (entry as { kind?: unknown } | null)?.kind === 'when')
    .map((entry) => (entry as { body?: unknown }).body)
    .filter((body) => body !== undefined);
}

/**
 * Every positively asserted expression node of every `when` condition.
 *
 * `!` is not descended into, for the reason `conditions` skips `unless`: those are
 * Cedar's two ways of negating, and a fact read out of either says the opposite of
 * what the policy means. `permit … when { !(context.outputKind == "range") }`
 * would otherwise put a `range` chip on the screen of a boundary that excludes
 * exactly that. No committed set uses `!`, and the officer writes these files.
 */
function walk(policy: LoadedPolicy, visit: (node: unknown) => void): void {
  const pending: unknown[] = [...conditions(policy)];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== 'object') continue;
    if (NOT in (node as Record<string, unknown>)) continue;
    visit(node);
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (value !== null && typeof value === 'object') pending.push(value);
    }
  }
}

/** Cedar's JSON form of `!expr`: `{"!": {"arg": … }}`. */
const NOT = '!';

/** `{ "<op>": { left, right } }`, Cedar's shape for every binary operator. */
function binary(node: unknown, operator: string): { left: unknown; right: unknown } | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const operands = (node as Record<string, unknown>)[operator];
  if (operands === null || typeof operands !== 'object') return undefined;
  const { left, right } = operands as { left?: unknown; right?: unknown };
  return left === undefined || right === undefined ? undefined : { left, right };
}

/** `{ "Value": … }` — a literal. */
function literal(node: unknown): string | number | boolean | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const value = (node as { Value?: unknown }).Value;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
}

/** The attribute `<variable>.<attr>` names, when the node is exactly that. */
function attributeOf(node: unknown, variable: string): string | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const access = (node as Record<string, unknown>)['.'];
  if (access === null || typeof access !== 'object') return undefined;
  const { left, attr } = access as { left?: unknown; attr?: unknown };
  if (typeof attr !== 'string') return undefined;
  if (left === null || typeof left !== 'object') return undefined;
  return (left as { Var?: unknown }).Var === variable ? attr : undefined;
}

function contextAttributeName(node: unknown): string | undefined {
  return attributeOf(node, 'context');
}

function isContextAttribute(node: unknown, attribute: string): boolean {
  return contextAttributeName(node) === attribute;
}
