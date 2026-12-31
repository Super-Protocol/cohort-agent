'use client';

import { useId } from 'react';
import { BoundarySentence, Caret, slotStyle } from '@/components/console/BoundarySentence';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { DraftSlot } from '@/lib/operator';
import { fill } from '@/lib/product/compose';

/**
 * The boundary while somebody is changing it.
 *
 * The same sentence as the applied one, read out of the same file
 * (`BoundarySentence`), with three things the applied sentence does not have:
 *
 * 1. **A heading that says what it is.** `Draft — not signed, not recorded`. The
 *    one thing that must never be ambiguous on this screen is whether what is on
 *    it is in force, and styling alone cannot carry that: a draft that merely
 *    looked a bit different from an applied sentence would be an applied sentence
 *    to anybody who had not seen both.
 * 2. **The allowed values, in the flow of the page.** Not a popover over the
 *    sentence: a menu drawn on top of the words it changes hides the sentence at
 *    the moment a person is deciding about it, and on a 1920 frame it is also the
 *    one element that can cover another one's text.
 * 3. **What changed, as a line a person can read out loud.** `smallest group
 *    10 → 25`, under the sentence, because the diff an officer signs is the
 *    reason this screen exists and it should not have to be found by comparing
 *    two paragraphs.
 */
export function DraftSentence({
  slots,
  openSlot,
  mode = 'draft',
  className,
}: {
  slots: readonly DraftSlot[];
  /** The slot whose allowed values are open, if any. */
  openSlot?: string;
  /**
   * `draft` is the sentence being changed; `review` is the same sentence once
   * the node has compiled it, where nothing is a control any more. A caret
   * beside a word a person is in the middle of signing invites the edit the
   * review exists to stop.
   */
  mode?: 'draft' | 'review';
  className?: string;
}) {
  /* `useId` rather than the slot id: light and dark render in one document in
     the published review, and two elements with one id is a duplicate-id
     violation however correct each half is on its own. */
  const frame = useId();
  const changes = slots.filter((slot) => slot.changed && slot.previous !== undefined);
  const open = slots.find((slot) => slot.id === openSlot && slot.choices !== undefined);

  return (
    <section className={cn('rounded-xl border border-primary-border bg-surface-1', className)}>
      <div className="flex items-center gap-3 rounded-t-xl border-b border-primary-border bg-primary-surface px-6 py-3">
        <h2 className="text-sm font-semibold text-primary">
          {mode === 'review' ? operator.boundary.review.sentence : operator.boundary.draftTitle}
        </h2>
      </div>
      <div className="p-6">
        <BoundarySentence
          slots={slots}
          className="border-0 bg-transparent p-0"
          renderSlot={(slot, id) => {
            const draft = slots.find((candidate) => candidate.id === id) ?? (slot as DraftSlot | undefined);
            if (!draft) return null;
            const editable = mode === 'draft' && draft.choices !== undefined;
            const content = (
              <>
                {draft.value}
                {editable ? <Caret /> : null}
                <span className="sr-only"> ({draft.source})</span>
              </>
            );
            if (!editable) return <span className={slotStyle({ effect: draft.effect })}>{content}</span>;
            return (
              <button
                type="button"
                aria-expanded={draft.id === openSlot}
                aria-controls={draft.id === openSlot ? `${frame}-${draft.id}` : undefined}
                className={cn(
                  slotStyle({ effect: draft.effect }),
                  draft.changed && 'ring-2 ring-ring ring-offset-2 ring-offset-surface-1',
                )}
                title={draft.source}
              >
                {content}
              </button>
            );
          }}
        />

        {changes.length === 0 ? null : (
          <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-1.5 border-t border-border pt-4 text-sm">
            {changes.map((slot) => (
              <li key={slot.id} className="flex items-center gap-2">
                <span className="text-muted-foreground">{labelOf(slot.id)}</span>
                <span className="font-mono text-muted-foreground line-through">{slot.previous}</span>
                <span aria-hidden="true" className="text-faint-foreground">
                  &rarr;
                </span>
                <span className="font-mono font-semibold text-primary">{slot.value}</span>
              </li>
            ))}
          </ul>
        )}

        {open === undefined ? null : (
          <div id={`${frame}-${open.id}`} className="mt-5 rounded-xl border border-border bg-surface-2 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {fill(operator.boundary.choiceTitle, { slot: labelOf(open.id) })}
            </p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {(open.choices ?? []).map((choice) => {
                const current = choice === open.value;
                return (
                  <li key={choice}>
                    <button
                      type="button"
                      aria-pressed={current}
                      className={cn(
                        'flex h-9 items-center rounded-[0.5625rem] border px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                        current
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border-strong bg-surface-1 hover:bg-surface-2',
                      )}
                    >
                      {choice}
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-sm text-muted-foreground">{operator.boundary.choiceNote}</p>
          </div>
        )}
      </div>
    </section>
  );
}

/** The word for a slot, for the change line and the choice list's heading. */
export function labelOf(id: string): string {
  return operator.boundary.slotLabels[id] ?? id;
}
