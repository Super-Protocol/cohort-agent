import { BoundarySentence, Caret, slotStyle } from '@/components/console/BoundarySentence';
import { operator } from '@/copy/operator';
import { membersOf } from '@/lib/boundary-draft';
import { cn } from '@/lib/cn';
import { type DraftSlot, labelOf, movedLabelOf } from '@/lib/operator';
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
  onOpenSlot,
  onChoose,
  className,
}: {
  slots: readonly DraftSlot[];
  /** The slot whose allowed values are open, if any. */
  openSlot?: string;
  /**
   * Open or close a slot's values. Absent in a story, where the sentence is a
   * frame and not a control: a slot with nowhere to send a click is still drawn,
   * because what it looks like is what the frame is for.
   */
  onOpenSlot?: (id: string | undefined) => void;
  /** Set a slot's value — one of its choices, a member of its list, or a number. */
  onChoose?: (id: string, value: string) => void;
  className?: string;
}) {
  const changes = slots.filter((slot) => slot.changed === true && slot.previous !== undefined);
  const open = slots.find((slot) => slot.id === openSlot && isEditable(slot));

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
            const editable = isEditable(draft);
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
                onClick={
                  onOpenSlot === undefined ? undefined : () => onOpenSlot(draft.id === openSlot ? undefined : draft.id)
                }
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

        {open === undefined ? null : open.number === true ? (
          <Floor slot={open} onChoose={onChoose} />
        ) : (
          <Choices slot={open} onChoose={onChoose} />
        )}
      </div>
    </section>
  );
}

/**
 * Whether this slot can be changed at all.
 *
 * A slot the node served with nothing behind it — the two `forbid` slots, whose
 * value is a context attribute, and the two output kinds, whose value *is* their
 * id — has nothing to choose between and no number to type, so it is drawn as a
 * word and not as a control (SUP-1344: a deployment draws a control only for
 * something it can do).
 */
function isEditable(slot: DraftSlot): boolean {
  return slot.choices !== undefined || slot.number === true;
}

/**
 * The values a slot may take, in the flow of the page.
 *
 * A list slot's buttons **toggle membership**: the classes slot's value is the
 * whole list, and narrowing it is switching one off. `aria-pressed` then says
 * whether that class is in the boundary, which is the question a reader of the
 * sentence is actually asking — and the same attribute a single-value slot uses
 * for "this is the value", because in both cases it is the state of that choice.
 */
function Choices({ slot, onChoose }: { slot: DraftSlot; onChoose?: (id: string, value: string) => void }) {
  const copy = operator.boundary;
  const members = slot.list === true ? membersOf(slot.value) : [slot.value];
  const order = slot.choices ?? [];
  return (
    <div id={`choices-${slot.id}`} className="mt-5 rounded-xl border border-border bg-surface-2 p-4">
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
        {fill(copy.choiceTitle, { slot: labelOf(slot.id) })}
      </p>
      <ul className="mt-3 flex flex-wrap gap-2">
        {order.map((choice) => {
          const current = members.includes(choice);
          return (
            <li key={choice}>
              <button
                type="button"
                aria-pressed={current}
                onClick={onChoose === undefined ? undefined : () => onChoose(slot.id, choice)}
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
      <p className="mt-3 text-sm text-muted-foreground">{slot.list === true ? copy.choiceListNote : copy.choiceNote}</p>
    </div>
  );
}

/**
 * The floor, which is a field and not a list of five round numbers.
 *
 * Nothing in the signed set bounds it: the compiler takes any whole number of at
 * least one, and what is too low is the officer's judgement
 * (`minimumOf` in `@cohort-agent/boundary`). A console that offered `5 · 10 · 25 ·
 * 50 · 100` would be inventing a constraint the boundary does not have, and an
 * officer who needs 12 would have to edit the files and re-sign to get it.
 *
 * It is not validated here either. The node compiles the draft on every keystroke
 * the preview answers, and a number it cannot compile comes back as its own
 * refusal with the field named — which is the message an officer can act on,
 * rather than this screen's guess at one.
 */
function Floor({ slot, onChoose }: { slot: DraftSlot; onChoose?: (id: string, value: string) => void }) {
  const copy = operator.boundary;
  return (
    <div id={`choices-${slot.id}`} className="mt-5 rounded-xl border border-border bg-surface-2 p-4">
      <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor={`slot-${slot.id}`}>
        {copy.numberTitle}
      </label>
      <input
        id={`slot-${slot.id}`}
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        value={slot.value}
        onChange={onChoose === undefined ? undefined : (event) => onChoose(slot.id, event.target.value)}
        readOnly={onChoose === undefined}
        className="mt-2.5 block h-10 w-40 rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3 text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      <p className="mt-3 max-w-[72ch] text-sm text-muted-foreground">{copy.numberNote}</p>
    </div>
  );
}
