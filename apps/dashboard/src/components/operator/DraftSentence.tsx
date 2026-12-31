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
 *    10 → 25`, under the sentence, in the words ADR-010 §2.6 fixes for the change
 *    history — so the line an officer reads before applying and the line the
 *    history shows afterwards are the same line.
 *
 * ## Why the slots are buttons and the choices are buttons
 *
 * A `<select>` would have been fewer lines. It would also have put the allowed
 * values behind a native menu that is drawn by the operating system, in its
 * language, over the sentence, and is on no screenshot — on the one control this
 * release exists for. The disclosure is `aria-expanded` / `aria-controls` on the
 * slot and a group of `aria-pressed` buttons underneath, which is the same
 * pattern a keyboard and a screen reader already know and which a camera can see.
 */
export function DraftSentence({
  slots,
  openSlot,
  className,
}: {
  slots: readonly DraftSlot[];
  /** The slot whose allowed values are open, if any. */
  openSlot?: string;
  className?: string;
}) {
  const changes = slots.filter((slot) => slot.changed === true && slot.previous !== undefined);
  const open = slots.find((slot) => slot.id === openSlot && slot.choices !== undefined);

  return (
    <section className={cn('rounded-xl border border-primary-border bg-surface-1', className)}>
      <div className="flex items-center gap-3 rounded-t-xl border-b border-primary-border bg-primary-surface px-6 py-3">
        <h2 className="text-sm font-semibold text-primary">{operator.boundary.draftTitle}</h2>
      </div>
      <div className="p-6">
        <BoundarySentence
          slots={slots}
          className="border-0 bg-transparent p-0"
          renderSlot={(slot, id) => {
            const draft = slots.find((candidate) => candidate.id === id) ?? (slot as DraftSlot | undefined);
            if (!draft) return null;
            const editable = draft.choices !== undefined;
            const content = (
              <>
                {draft.value}
                {editable ? <Caret /> : null}
                {/* The slot's own rule, and — where it moved — what it moved
                    from. Both are read out by a screen reader in the sentence,
                    which is where a sighted reader gets them from the strike
                    line underneath. */}
                <span className="sr-only">
                  {' '}
                  ({draft.source}
                  {draft.changed === true && draft.previous !== undefined
                    ? `, ${fill(operator.boundary.changedSlot, { previous: draft.previous })}`
                    : ''}
                  )
                </span>
              </>
            );
            if (!editable) return <span className={slotStyle({ effect: draft.effect })}>{content}</span>;
            return (
              <button
                type="button"
                aria-expanded={draft.id === openSlot}
                aria-controls={draft.id === openSlot ? `choices-${draft.id}` : undefined}
                className={cn(
                  slotStyle({ effect: draft.effect }),
                  /* A moved slot is outlined rather than re-coloured: its colour
                     already says whether the rule permits or forbids, and a
                     second meaning on the same surface is one too many. */
                  draft.changed === true && 'ring-2 ring-ring ring-offset-2 ring-offset-surface-1',
                )}
                title={draft.source}
              >
                {content}
              </button>
            );
          }}
        />

        {changes.length === 0 ? (
          <p className="mt-5 border-t border-border pt-4 text-sm text-muted-foreground">
            {operator.boundary.draftUnchanged}
          </p>
        ) : (
          <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-1.5 border-t border-border pt-4 text-sm">
            {changes.map((slot) => (
              <li key={slot.id} className="flex items-center gap-2">
                <span className="text-muted-foreground">{movedLabelOf(slot.id)}</span>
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
          <div id={`choices-${open.id}`} className="mt-5 rounded-xl border border-border bg-surface-2 p-4">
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

/** The word for a slot, with its article: for a heading that names one. */
export function labelOf(id: string): string {
  return operator.boundary.slotLabels[id] ?? id;
}

/** The same word in a line that is already about a slot, so without the article. */
export function movedLabelOf(id: string): string {
  return operator.boundary.movedLabels[id] ?? labelOf(id);
}
