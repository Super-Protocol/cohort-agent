import { describe, expect, it } from 'vitest';

import { cedarDiffOf, diffCountOf, draftOf, isChanged, movedOf } from './boundary-draft';
import type { BoundarySlot } from './room';

const applied: BoundarySlot[] = [
  { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'classes', value: 'age.band, biomarker.x.presence, dx.c50', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'clinic-no-raw-records' },
  { id: 'free-text', value: 'freeText', effect: 'forbid', source: 'clinic-no-free-text' },
];

const LABELS: Record<string, string> = { minimum: 'smallest group', classes: 'attribute classes' };
const label = (id: string) => LABELS[id] ?? id;

describe('the draft over the applied sentence', () => {
  it('keeps every slot and marks only the one that moved', () => {
    const draft = draftOf(applied, { minimum: '25' });
    expect(draft).toHaveLength(applied.length);
    expect(draft.filter((slot) => slot.changed)).toEqual([
      { id: 'minimum', value: '25', effect: 'permit', source: 'clinic-aggregates', changed: true, previous: '10' },
    ]);
    expect(isChanged(draft)).toBe(true);
  });

  it('is not a change when the value is set back to what is applied', () => {
    /* An apply that changes nothing would still be a new generation, a new
       signature and a receipt saying an officer changed the boundary. The screen
       has to be able to tell the difference, and this is where it does. */
    const draft = draftOf(applied, { minimum: '10' });
    expect(draft.some((slot) => slot.changed)).toBe(false);
    expect(isChanged(draft)).toBe(false);
  });

  it('carries the choices a slot offers and leaves a slot with none uneditable', () => {
    const draft = draftOf(applied, {}, { minimum: ['5', '10', '25'] });
    expect(draft.find((slot) => slot.id === 'minimum')?.choices).toEqual(['5', '10', '25']);
    expect(draft.find((slot) => slot.id === 'raw')?.choices).toBeUndefined();
  });
});

describe('what moved, in the words ADR-010 §2.6 fixes', () => {
  it('reads as the slot, its old value and its new one', () => {
    expect(movedOf(draftOf(applied, { minimum: '15' }), label)).toBe('smallest group 10 → 15');
  });

  it('joins two moves rather than naming only the first', () => {
    const draft = draftOf(applied, { minimum: '25', classes: 'age.band, dx.c50' });
    expect(movedOf(draft, label)).toBe(
      'attribute classes age.band, biomarker.x.presence, dx.c50 → age.band, dx.c50 · smallest group 10 → 25',
    );
  });

  it('is empty for a draft that moved nothing', () => {
    expect(movedOf(draftOf(applied, {}), label)).toBe('');
  });
});

/* The two rules of the committed clinic set that carry the floor, shortened to
   the lines that matter. Raising the smallest group rewrites one line inside
   each of them, and the whole argument for showing the Cedar beside the sentence
   is that one word in the sentence is two edits in two different rules. */
const APPLIED_CEDAR = `@id("clinic-aggregates")
permit (
  principal,
  action == Cohort::Action::"Exchange"
) when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-psi-run")
permit (
  principal,
  action == Cohort::Action::"RunPsi"
) when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};`;

const COMPILED_CEDAR = APPLIED_CEDAR.replaceAll('>= 10', '>= 25');

describe('the compiled set beside the applied one', () => {
  const lines = cedarDiffOf(APPLIED_CEDAR, COMPILED_CEDAR);

  it('marks the two lines that changed and no others', () => {
    expect(diffCountOf(lines)).toEqual({ added: 2, removed: 2 });
    expect(lines.filter((line) => line.state === 'removed').map((line) => line.text.trim())).toEqual([
      'context.minSampleSize >= 10 &&',
      'context.minSampleSize >= 10 &&',
    ]);
    expect(lines.filter((line) => line.state === 'added').map((line) => line.text.trim())).toEqual([
      'context.minSampleSize >= 25 &&',
      'context.minSampleSize >= 25 &&',
    ]);
  });

  it('keeps every line of the compiled set, in its own order', () => {
    const kept = lines.filter((line) => line.state !== 'removed').map((line) => line.text);
    expect(kept).toEqual(COMPILED_CEDAR.split('\n'));
  });

  it('marks nothing when the compiled set is the applied one', () => {
    const same = cedarDiffOf(APPLIED_CEDAR, APPLIED_CEDAR);
    expect(diffCountOf(same)).toEqual({ added: 0, removed: 0 });
    expect(same.map((line) => line.text)).toEqual(APPLIED_CEDAR.split('\n'));
  });

  it('marks a whole policy that was added rather than every line after it', () => {
    /* The reason this is a longest-common-subsequence diff and not a positional
       comparison: a set that gained a rule shifts every line after it, and a
       positional diff would report the rest of the file as changed on the one
       screen where the diff is what is being signed. */
    const withExtra = `${APPLIED_CEDAR}\n\n@id("clinic-no-free-text")\nforbid (principal, action, resource) when { context.freeText };`;
    const added = cedarDiffOf(APPLIED_CEDAR, withExtra);
    expect(diffCountOf(added)).toEqual({ added: 3, removed: 0 });
  });

  it('marks a removed policy as removed and keeps it on the screen', () => {
    const shorter = APPLIED_CEDAR.split('\n').slice(0, 8).join('\n');
    const removed = cedarDiffOf(APPLIED_CEDAR, shorter);
    expect(diffCountOf(removed).removed).toBeGreaterThan(0);
    expect(diffCountOf(removed).added).toBe(0);
  });
});
