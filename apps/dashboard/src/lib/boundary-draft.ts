/**
 * The three things the boundary editor computes, and nothing else (SUP-1389).
 *
 * The division of labour ADR-010 §2.2 fixes is that the **node** compiles the
 * slots to Cedar, validates the set against the schema, computes the meaning hash
 * and signs — in that order, atomically. None of those four happen here. What
 * happens here is presentation over two documents the node served: which slots a
 * person has changed, what moved in the sentence's own words, and which lines of
 * the compiled text differ from the applied one.
 *
 * That line is worth being exact about, because getting it wrong is the one way
 * this screen could lie. A browser that compiled its own Cedar would be showing a
 * reader a set that nothing is going to sign; a browser that computed its own
 * hash would be putting a number on screen that no peer will ever see. Marking
 * the difference between two texts a node produced is neither.
 */

import type { CedarLine, DraftSlot } from '@/lib/operator';
import type { BoundarySlot } from '@/lib/room';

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
  choices: Readonly<Record<string, readonly string[] | undefined>> = {},
): DraftSlot[] {
  return applied.map((slot) => {
    const next = changes[slot.id];
    const changed = next !== undefined && next !== slot.value;
    return {
      id: slot.id,
      value: next ?? slot.value,
      effect: slot.effect,
      source: slot.source,
      ...(choices[slot.id] === undefined ? {} : { choices: choices[slot.id] }),
      ...(changed ? { changed: true, previous: slot.value } : {}),
    };
  });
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
