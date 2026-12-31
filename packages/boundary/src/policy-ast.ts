import type { LoadedPolicy } from './policy-set.js';

/**
 * The few shapes this application reads out of Cedar's own JSON form of a policy.
 *
 * Extracted from `boundary-slots.ts` when the compiler that writes those shapes
 * was added (SUP-1380): the reader and the writer have to agree about what
 * `context.minSampleSize >= 10` looks like in an AST, and two copies of these
 * eight functions would be two answers to that question — the exact drift the
 * round-trip property test exists to catch.
 *
 * Everything here is deliberately literal. It recognises
 * `context.<attr> == "<value>"`, `context.<attr> >= <number>`, a `context.<attr>`
 * tested as a flag, a `<var>.<attr>.containsAll(...)` and a comparison of two
 * context attributes, and it reads nothing under a negation — see `walk` and
 * `conditions` for why.
 */

/** Every `"value"` some `context.<attr> == "value"` in this policy names. */
export function equalities(policy: LoadedPolicy, attribute: string): string[] {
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
export function atLeasts(policy: LoadedPolicy, attribute: string): number[] {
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
export function flags(policy: LoadedPolicy): string[] {
  const found: string[] = [];
  for (const condition of conditions(policy)) {
    collectFlags(condition, found);
  }
  return found;
}

/**
 * Whether this policy compares two context attributes with one operator —
 * `context.minSampleSize > context.passportKMax`, the passport ceiling.
 *
 * Both operands have to be context attributes, which is what tells the two
 * passport rules from the floor a slot reports: `context.minSampleSize >= 10`
 * compares an attribute with a number and is the officer's threshold, while
 * these two compare the request with the scope the passport granted and carry no
 * number at all.
 */
export function comparesContext(policy: LoadedPolicy, left: string, operator: string, right: string): boolean {
  let found = false;
  walk(policy, (node) => {
    const compare = binary(node, operator);
    if (compare === undefined) return;
    if (isContextAttribute(compare.left, left) && isContextAttribute(compare.right, right)) found = true;
  });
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
export function containsAllOn(policy: LoadedPolicy, variable: string, attribute: string): boolean {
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
export function conditions(policy: LoadedPolicy): unknown[] {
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
export function walk(policy: LoadedPolicy, visit: (node: unknown) => void): void {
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
export function binary(node: unknown, operator: string): { left: unknown; right: unknown } | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const operands = (node as Record<string, unknown>)[operator];
  if (operands === null || typeof operands !== 'object') return undefined;
  const { left, right } = operands as { left?: unknown; right?: unknown };
  return left === undefined || right === undefined ? undefined : { left, right };
}

/** `{ "Value": … }` — a literal. */
export function literal(node: unknown): string | number | boolean | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const value = (node as { Value?: unknown }).Value;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
}

/** The attribute `<variable>.<attr>` names, when the node is exactly that. */
export function attributeOf(node: unknown, variable: string): string | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const access = (node as Record<string, unknown>)['.'];
  if (access === null || typeof access !== 'object') return undefined;
  const { left, attr } = access as { left?: unknown; attr?: unknown };
  if (typeof attr !== 'string') return undefined;
  if (left === null || typeof left !== 'object') return undefined;
  return (left as { Var?: unknown }).Var === variable ? attr : undefined;
}

export function contextAttributeName(node: unknown): string | undefined {
  return attributeOf(node, 'context');
}

export function isContextAttribute(node: unknown, attribute: string): boolean {
  return contextAttributeName(node) === attribute;
}

/**
 * The entity uid a `resource == Cohort::Dataset::"x"` head names.
 *
 * Read from the policy's own scope rather than from its conditions, because that
 * is where Cedar puts it: `{"resource": {"op": "==", "entity": {"type": …, "id": …}}}`.
 */
export function scopeEntity(
  policy: LoadedPolicy,
  slot: 'principal' | 'action' | 'resource',
): { type: string; id: string } | undefined {
  const ast = policy.ast;
  if (ast === null || typeof ast !== 'object') return undefined;
  const scope = (ast as Record<string, unknown>)[slot];
  if (scope === null || typeof scope !== 'object') return undefined;
  const { op, entity } = scope as { op?: unknown; entity?: unknown };
  if (op !== '==') return undefined;
  if (entity === null || typeof entity !== 'object') return undefined;
  const { type, id } = entity as { type?: unknown; id?: unknown };
  return typeof type === 'string' && typeof id === 'string' ? { type, id } : undefined;
}
