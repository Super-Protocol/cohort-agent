/**
 * What the boundary editor computes, and nothing else (SUP-1389, SUP-1400).
 *
 * The division of labour ADR-010 §2.2 fixes is that the **node** compiles the
 * slots to Cedar, validates the set against the schema, computes the meaning hash
 * and signs — in that order, atomically. None of those four happen here. What
 * happens here is presentation over documents the node served: which slots a
 * person has changed, what moved in the sentence's own words, which lines of the
 * compiled text differ from the applied one, and — for the history and the
 * rollback it offers — which sentence an earlier generation was running, walked
 * back through the moves the node recorded between each pair of them.
 *
 * That line is worth being exact about, because getting it wrong is the one way
 * this screen could lie. A browser that compiled its own Cedar would be showing a
 * reader a set that nothing is going to sign; a browser that computed its own
 * hash would be putting a number on screen that no peer will ever see. Marking
 * the difference between two texts a node produced is neither.
 */

import type { BoundaryChange, BoundaryDiffEntry } from '@cohort-agent/schemas';

import type { BoundaryGeneration, CedarLine, DraftSlot, Role } from '@/lib/operator';
import type { BoundarySlot } from '@/lib/room';

/**
 * How one slot of the sentence is edited, where it is editable at all.
 *
 * Every field here has to come from a document: the choices a slot offers are the
 * values some signed thing names, and a slot with nothing behind it is drawn as
 * the applied value and nothing else. `number` is the exception that proves it —
 * the floor is bounded by no document, so it is a field rather than a list of
 * numbers this screen made up ({@link DraftSlot.number}).
 */
export interface SlotEdit {
  /** The values this slot may take, as a signed document names them. */
  choices?: readonly string[];
  /** The value is a list of `choices`; choosing one adds or drops it. */
  list?: boolean;
  /** A whole number of people, typed rather than chosen. */
  number?: boolean;
}

/**
 * The applied sentence with a person's changes laid over it.
 *
 * `changes` is keyed by slot id and holds only what they touched, so a draft that
 * equals the applied set has no slot marked — which is what lets the screen say
 * "nothing to apply" rather than offering an apply that would be a no-op with a
 * receipt attached to it.
 *
 * A change back to the applied value is **not** a change: it is marked by
 * comparing against the applied slot, not by whether the key is present.
 */
export function draftOf(
  applied: readonly BoundarySlot[],
  changes: Readonly<Record<string, string | undefined>>,
  edits: Readonly<Record<string, SlotEdit | undefined>> = {},
): DraftSlot[] {
  return applied.map((slot) => {
    const next = changes[slot.id];
    const changed = next !== undefined && next !== slot.value;
    const edit = edits[slot.id];
    return {
      id: slot.id,
      value: next ?? slot.value,
      effect: slot.effect,
      source: slot.source,
      ...(edit?.choices === undefined ? {} : { choices: edit.choices }),
      ...(edit?.list === true ? { list: true } : {}),
      ...(edit?.number === true ? { number: true } : {}),
      ...(changed ? { changed: true, previous: slot.value } : {}),
    };
  });
}

/**
 * A list slot's value with one member added or dropped — the whole of what a
 * choice button does on a slot whose value is a list.
 *
 * The order is the applied set's own, not the order somebody clicked in: the
 * compiler sorts the classes it writes (`classesOf` in `@cohort-agent/boundary`),
 * so a draft that reordered them would show a diff the apply then does not
 * produce. The empty list is returned as the empty string and refused by the node
 * by name — *a boundary over no attribute class at all permits nothing* — which
 * is the refusal the officer should read, rather than a button this screen
 * quietly declined to answer.
 */
export function toggledList(value: string, member: string, order: readonly string[]): string {
  const present = membersOf(value);
  const next = present.includes(member) ? present.filter((name) => name !== member) : [...present, member];
  return order.filter((name) => next.includes(name)).join(', ');
}

/** The members of a list slot's value, as the sentence joins them. */
export function membersOf(value: string): string[] {
  return value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/**
 * The sentence as a reader sees it, from the sentence as the node wires it.
 *
 * The two `forbid` slots carry a **context attribute** as their value —
 * `rawRecords`, `freeText` — because a noun in the node's document would be
 * English inside the measured image, and the glossary is the dashboard's
 * (`product.console.slotNouns`). The draft keeps the node's value, because that
 * is what travels back on the apply; this is the one place the two are allowed to
 * differ, and it differs only on the way to the screen.
 */
export function shownDraft(draft: readonly DraftSlot[], noun: (id: string) => string | undefined): DraftSlot[] {
  return draft.map((slot) => {
    const shown = noun(slot.id);
    /* Only the two `forbid` slots have a noun, and neither is editable: a slot
       whose value is a context attribute has nothing to choose between, so there
       is no changed value here to leave alone. */
    return shown === undefined ? slot : { ...slot, value: shown };
  });
}

/**
 * The sentence an earlier generation was running, walked back through the change
 * history.
 *
 * Rolling back is applying an earlier sentence again (ADR-010 §2.6), and the node
 * serves no endpoint that hands out an older generation's slots — what it serves
 * is what moved between each pair of generations (`diff`). So the slots of
 * generation *n* are the slots in force with every move after *n* undone, newest
 * first. Nothing is computed here that the node did not state: each step reads
 * one `from` out of one entry of one record's diff.
 *
 * `undefined` where the walk cannot be completed — a history with a gap in it, or
 * a generation it does not reach. A rollback offered from a reconstruction with a
 * hole in it would put a sentence on screen that no generation ever was, and the
 * screen draws no rollback control at all rather than that.
 */
export function slotsAtOf(
  inForce: readonly BoundarySlot[],
  history: readonly BoundaryChange[],
  generation: number,
): BoundarySlot[] | undefined {
  const newest = history.map((entry) => entry.generation).reduce((high, one) => Math.max(high, one), -1);
  if (generation < 0 || generation > newest) return undefined;

  let slots: BoundarySlot[] | undefined = [...inForce];
  for (let step = newest; step > generation; step -= 1) {
    const entry = history.find((candidate) => candidate.generation === step);
    if (entry === undefined || entry.previousHash === undefined) return undefined;
    slots = undone(slots, entry.diff);
    if (slots === undefined) return undefined;
  }
  return slots;
}

/**
 * One generation's moves, undone: `to` goes back to `from`.
 *
 * `undefined` where one of them cannot be, which is the whole reason this returns
 * an option rather than a best effort. A generation that **dropped** a slot is
 * undone by putting it back, and the record says what it held (`from`) and not
 * which Cedar rule it lived in — the chain carries slots, not policies. A
 * reconstruction that invented a `source` would be naming a rule nobody wrote,
 * and one that skipped the entry would be a sentence with that part of it missing;
 * both are the thing {@link slotsAtOf} answers `undefined` to avoid.
 */
function undone(slots: readonly BoundarySlot[], diff: readonly BoundaryDiffEntry[]): BoundarySlot[] | undefined {
  const next = [...slots];
  for (const moved of diff) {
    const at = next.findIndex((slot) => slot.id === moved.id);
    if (moved.from === undefined) {
      // The slot was not in the set before this generation: this generation added
      // the rule, so undoing it drops the slot.
      if (at >= 0) next.splice(at, 1);
      continue;
    }
    const existing = next[at];
    if (existing === undefined) return undefined;
    next[at] = { ...existing, value: moved.from };
  }
  return next;
}

/**
 * The slots to open a rollback draft with, or nothing.
 *
 * A rollback is applying an earlier sentence again, and the draft it opens is the
 * applied sentence with values laid over it ({@link draftOf}) — which can say
 * *this slot reads differently* and cannot say *this slot is not in that set at
 * all*. So a generation whose sentence has a different **shape** from the one in
 * force gets no rollback: a generation that added a rule is undone by dropping it,
 * and a draft built over the slots in force would quietly keep it and apply a set
 * that is not the generation it names.
 *
 * Narrower than {@link slotsAtOf} on purpose, and used wherever a rollback is
 * offered or opened, so the control and the screen behind it agree about which
 * generations are reachable.
 */
export function rollbackSlotsOf(
  inForce: readonly BoundarySlot[],
  history: readonly BoundaryChange[],
  generation: number,
): BoundarySlot[] | undefined {
  const slots = slotsAtOf(inForce, history, generation);
  if (slots === undefined) return undefined;
  const shape = inForce.map((slot) => slot.id).join('|');
  return slots.map((slot) => slot.id).join('|') === shape ? slots : undefined;
}

/**
 * The change history as the table renders it, newest first.
 *
 * A projection and nothing else: every field is one the node served on
 * `GET /internal/console/boundary` (`history[]`), with two things decided here —
 * the sentence's own words for what moved, which live in the copy file, and
 * whether a generation's receipt is one this node still serves. The second is
 * ADR-010 §5's amendment: a `boundary.applied` span id resolves only until the
 * next restart, because a receipt is signed by a key that exists in the process
 * that wrote it, while the record naming it is on the state volume. So the span
 * id is always rendered and the *link* is drawn only where there is something to
 * open — which is what `receiptHrefs` already does for a row with no entry.
 */
export function generationsOf(
  history: readonly BoundaryChange[],
  inForce: number,
  words: {
    /** The sentence's own word for a slot (`movedLabelOf`). */
    label: (id: string) => string;
    /** A node timestamp as this product writes one (`formatMoment`). */
    moment: (at: string) => string;
  },
): BoundaryGeneration[] {
  return history.map((entry) => ({
    generation: entry.generation,
    hash: entry.policyHash,
    ...(entry.previousHash === undefined ? {} : { previousHash: entry.previousHash }),
    who: entry.appliedBy ?? shortSubject(entry.actor?.subjectHash),
    ...(entry.actor?.role === undefined ? {} : { role: entry.actor.role as Role }),
    when: words.moment(entry.at),
    moved: movedLine(entry.diff, words.label),
    ...(entry.receiptSpanId === undefined ? {} : { receiptSpanId: entry.receiptSpanId }),
    /* Generation 0 and a rebuilt anchor are the two rows no console request
       produced, and both are recognised the same way: the record carries no
       actor, because there was nobody to carry (ADR-010 §3.4 and §3.6). */
    ...(entry.actor === undefined ? { anchored: true } : {}),
    ...(entry.generation === inForce ? { current: true } : {}),
  }));
}

/** `minimum 10 → 15`, out of the node's own slot diff. */
function movedLine(diff: readonly BoundaryDiffEntry[], label: (id: string) => string): string {
  return diff.map((moved) => `${label(moved.id)} ${moved.from ?? '—'} → ${moved.to ?? '—'}`).join(' · ');
}

/**
 * The twelve characters of a subject hash a row falls back to.
 *
 * `appliedBy` comes from the private store and a deployment that has lost it — a
 * restore, a state volume from another organization — has the published half and
 * no name. The hash is what the receipt actually carries (§2.3), so the row shows
 * that rather than `unknown`.
 */
function shortSubject(subjectHash: string | undefined): string {
  if (subjectHash === undefined) return '';
  const value = subjectHash.startsWith('sha256/') ? subjectHash.slice('sha256/'.length) : subjectHash;
  return value.slice(0, 12);
}

/** Whether this draft is a change at all. */
export function isChanged(draft: readonly DraftSlot[]): boolean {
  return draft.some((slot) => slot.changed === true);
}

/**
 * What moved, in the words ADR-010 §2.6 fixes for the change-history line:
 * `minimum 10 → 15`, joined by a middle dot where more than one slot moved.
 *
 * `label` is the sentence's word for the slot, passed in rather than imported, so
 * the one copy of those words stays in `src/copy/operator.ts` and this file stays
 * free of English.
 */
export function movedOf(draft: readonly DraftSlot[], label: (id: string) => string): string {
  return draft
    .filter((slot) => slot.changed === true && slot.previous !== undefined)
    .map((slot) => `${label(slot.id)} ${slot.previous} → ${slot.value}`)
    .join(' · ');
}

/**
 * The compiled set, line by line, with the lines that differ from the applied one
 * marked.
 *
 * A longest-common-subsequence diff rather than a line-for-line comparison:
 * raising the smallest group rewrites one line inside two different rules, and a
 * positional comparison of a set that gained or lost a policy marks every line
 * after the first difference as changed — which is a diff that tells an officer
 * nothing on the one screen where the diff is the thing being signed.
 *
 * Both texts come from the node: `applied` is the signed set this node is
 * running, `compiled` is what it compiled out of the draft.
 */
export function cedarDiffOf(applied: string, compiled: string): CedarLine[] {
  const before = applied.split('\n');
  const after = compiled.split('\n');
  const common = lcs(before, after);

  const lines: CedarLine[] = [];
  let i = 0;
  let j = 0;
  for (const anchor of common) {
    while (i < anchor.before) {
      lines.push({ text: before[i] ?? '', state: 'removed' });
      i += 1;
    }
    while (j < anchor.after) {
      lines.push({ text: after[j] ?? '', state: 'added' });
      j += 1;
    }
    lines.push({ text: after[j] ?? '' });
    i += 1;
    j += 1;
  }
  while (i < before.length) {
    lines.push({ text: before[i] ?? '', state: 'removed' });
    i += 1;
  }
  while (j < after.length) {
    lines.push({ text: after[j] ?? '', state: 'added' });
    j += 1;
  }
  return lines;
}

/** How many lines this diff marks, which is what the preview's header counts. */
export function diffCountOf(lines: readonly CedarLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((line) => line.state === 'added').length,
    removed: lines.filter((line) => line.state === 'removed').length,
  };
}

/** The positions of the longest common subsequence of two line arrays. */
function lcs(before: readonly string[], after: readonly string[]): { before: number; after: number }[] {
  const table: number[][] = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      const row = table[i];
      const nextRow = table[i + 1];
      if (row === undefined || nextRow === undefined) continue;
      row[j] = before[i] === after[j] ? (nextRow[j + 1] ?? 0) + 1 : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }

  const anchors: { before: number; after: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      anchors.push({ before: i, after: j });
      i += 1;
      j += 1;
      continue;
    }
    if ((table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0)) i += 1;
    else j += 1;
  }
  return anchors;
}

/**
 * The officer's own reading of each rule, pre-filled from the set in force.
 *
 * `@summary` is inside Cedar's AST, so the line travels under the same meaning
 * hash as the rule it describes — which is why the node refuses to author one and
 * refuses an apply that leaves one out (`boundaryOf`). The node's own loader is
 * what parsed these off the signed set (`policy.rules[].text`), so this is a
 * rename of two fields and not a second parser.
 */
export function summariesOf(rules: readonly { id: string; text: string }[]): Record<string, string> {
  return Object.fromEntries(rules.map((rule) => [rule.id, rule.text]));
}

/**
 * The rules whose reading still names a value this draft moved.
 *
 * Raising the floor from 10 to 25 leaves two summaries saying *for groups of at
 * least 10 people*, and nothing may rewrite them: the node will not author a
 * reading, and a console that rewrote one would be putting words under the
 * officer's meaning hash that the officer did not write. So the screen offers the
 * field for exactly those rules and for no others — a column of six text fields on
 * every draft is six questions nobody asked.
 *
 * Matched on a word boundary, because `10` is inside `100` and a summary about a
 * hundred patients is not a summary about this change.
 */
export function staleSummariesOf(
  rules: readonly { id: string; text: string }[],
  draft: readonly DraftSlot[],
): string[] {
  const moved = draft
    .filter((slot) => slot.changed === true && slot.previous !== undefined)
    /* What a reading can have gone stale about is a value this change **took
       away**. On a list slot that is the members the draft dropped and not the
       whole previous list: adding a class leaves every retained one still true of
       every rule that names it, and flagging those would ask the officer to
       rewrite six accurate sentences. */
    .flatMap((slot) => {
      const before = membersOf(slot.previous as string);
      const after = new Set(membersOf(slot.value));
      return before.filter((value) => !after.has(value));
    });
  if (moved.length === 0) return [];
  return rules.filter((rule) => moved.some((value) => mentions(rule.text, value))).map((rule) => rule.id);
}

/** Whether a reading names this value as a word of its own. */
function mentions(text: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w.])${escaped}($|[^\\w.])`).test(text);
}

/**
 * The boundary file of the signed set, which is what a preview is a new version
 * of.
 *
 * The compiler writes one `boundary.cedar` (`POLICY_SET_FILE.boundary`) and the
 * preview's `lines` are that file; the diff beside the sentence is therefore that
 * file against the one in force. A set whose officer named the file something
 * else still has exactly one `.cedar` in what the node serves, so the fallback is
 * the only one there is rather than a guess between several.
 */
export function appliedCedarOf(source: readonly { file: string; text: string }[]): string {
  const named = source.find((file) => file.file === 'boundary.cedar');
  if (named !== undefined) return named.text;
  return source.length === 1 ? (source[0]?.text ?? '') : source.map((file) => file.text).join('\n');
}
