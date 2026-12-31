import type { BoundarySlot } from '@cohort-agent/schemas';

import { atLeasts, containsAllOn, equalities, flags } from './policy-ast.js';
import type { UnverifiedPolicySet } from './policy-set.js';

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
export const FORBID_SLOTS: ReadonlyArray<{ id: BoundarySlotId; attribute: string }> = [
  { id: 'raw', attribute: 'rawRecords' },
  { id: 'free-text', attribute: 'freeText' },
];

/** The context attribute whose permitted values the first two slots name. */
export const OUTPUT_KIND = 'outputKind';
/** The context attribute whose floor the `minimum` slot names. */
export const MIN_SAMPLE_SIZE = 'minSampleSize';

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
