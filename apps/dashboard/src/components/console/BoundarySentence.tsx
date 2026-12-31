import { cva } from 'class-variance-authority';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { BoundarySlot } from '@/lib/room';

/**
 * The organization's boundary, as one sentence a person can read out loud.
 *
 * The sentence **is** the policy: every slot is a value out of the signed Cedar
 * set, and the Cedar text sits beside it (`PolicySource`) so the two can be
 * lined up character for character. Nothing here is advisory copy about what the
 * application tries to do — if the sentence and the policy could disagree, the
 * screen would be the wrong place to read the boundary from.
 *
 * Slots are rendered as controls because they are editable in the product: a
 * change produces a new signed pack, which is the console's one write path.
 */
export const slotStyle = cva(
  'mx-0.5 inline-flex items-center gap-2 rounded-[0.625rem] border px-3 py-1 font-semibold',
  {
    variants: {
      effect: {
        permit: 'border-primary-border bg-primary-surface text-primary',
        forbid: 'border-blocked-border bg-blocked-surface text-blocked',
      },
    },
    defaultVariants: { effect: 'permit' },
  },
);

export function BoundarySentence({
  slots,
  editable = true,
  renderSlot,
  className,
}: {
  slots: readonly BoundarySlot[];
  /** A boundary a reader may not change is still a boundary they must read. */
  editable?: boolean;
  /**
   * How each slot is drawn, where the default is not enough.
   *
   * The sentence itself — which words surround the slots, and in what order —
   * exists in this one file and must go on existing in one file: the operator
   * console of SUP-1377 edits the same sentence, and a second copy of it would
   * be a second boundary to keep in step with the signed set. So the draft passes
   * its own slot renderer and reads the sentence from here (`DraftSentence`).
   */
  renderSlot?: (slot: BoundarySlot | undefined, id: string) => React.ReactNode;
  className?: string;
}) {
  const find = (id: string) => slots.find((candidate) => candidate.id === id);
  const permit = (id: string) => (renderSlot ? renderSlot(find(id), id) : <Slot slot={find(id)} editable={editable} />);

  return (
    <div className={cn('rounded-xl border border-border bg-surface-1 p-6', className)}>
      <p className="text-[1.6875rem] leading-[2.75rem] tracking-tight">
        Our records may answer {permit('aggregate')} and {permit('range')} questions about {permit('classes')}, for
        groups of at least {permit('minimum')} people.
      </p>
      <p className="mt-3.5 text-[1.6875rem] leading-[2.75rem] tracking-tight">
        {permit('raw')} and {permit('free-text')} never leave this perimeter.
      </p>
      <p className="mt-4 text-sm text-muted-foreground">{product.console.boundaryRefusal}</p>
    </div>
  );
}

function Slot({ slot: value, editable }: { slot?: BoundarySlot; editable: boolean }) {
  if (!value) return null;
  const content = (
    <>
      {value.value}
      {editable ? <Caret /> : null}
      <span className="sr-only"> ({value.source})</span>
    </>
  );
  if (!editable) return <span className={slotStyle({ effect: value.effect })}>{content}</span>;
  return (
    <button type="button" className={slotStyle({ effect: value.effect })} title={value.source}>
      {content}
    </button>
  );
}

export function Caret() {
  return (
    <svg width="9" height="6" viewBox="0 0 10 6" aria-hidden="true" className="opacity-70">
      <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
