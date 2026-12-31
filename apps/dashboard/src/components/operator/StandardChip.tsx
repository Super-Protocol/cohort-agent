import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { StandardId } from '@/lib/operator';

/**
 * The name of the standard the element beside it is an instance of.
 *
 * Denis asked for the standards to be visible; the CTO fixed how much: **one
 * canonical place and contextual chips, nothing more, and never in a headline**
 * (2026-12-31). So a chip is the smallest thing on its row — the same size as an
 * eyebrow, no colour of its own, no icon, no tooltip — and it never takes the
 * place of a word a reader needs. `Cedar` sits on the rule both engines
 * evaluate; it does not sit on the boundary's title.
 *
 * It is a word, not a badge: the outcome colours of this product mean admitted,
 * declined and blocked, and a standards chip borrowing one of them would be
 * three seconds of a reader deciding whether `Cedar` passed something.
 *
 * One per element. A row that needs two of them is a row describing two things.
 */
export function StandardChip({ id, className }: { id: StandardId; className?: string }) {
  const label = operator.standards.labels[id];
  if (label === undefined) return null;
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-full border border-border bg-surface-2 px-2 text-eyebrow font-medium tracking-wide text-faint-foreground',
        className,
      )}
    >
      {label}
    </span>
  );
}
