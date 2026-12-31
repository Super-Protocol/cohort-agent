import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';

/**
 * The open standard a particular element of the product is built on.
 *
 * Denis asked for the CEO's eight standards to be visible in the UI, "but
 * reasonably" — and reasonably is the CTO's ruling: one canonical place (the
 * Overview table, SUP-1387's to build) and a contextual chip only where the
 * standard actually acts. This is that chip, defined once so SUP-1387 reuses it
 * rather than drawing a second one.
 *
 * ## Three rules it keeps, and each one is a way it could have gone wrong
 *
 * 1. **Never in a headline, never coloured.** It is the last thing on its card a
 *    reader should notice. The outline tone and the faint foreground put it below
 *    every value and every label on the same card — which is the whole of
 *    "reasonably". A chip that competed with the four checks would cost the
 *    ten-second read to gain a logo.
 * 2. **One per element.** `Cedar` sits on the rule the engines evaluate and
 *    nowhere else; `IETF RATS` on the four checks and nowhere else. Two chips on
 *    one card is a badge collection.
 * 3. **It says what it is, not only what it is called.** `RATS` with nothing
 *    behind it is an acronym; the accessible name and the `title` carry the
 *    sentence, so the reader who does not recognise the word still learns the
 *    fact. That is also why this is not a link: the thing a reader wants is one
 *    sentence, and this product does not send anybody to a specification.
 *
 * It asserts nothing the node did not do. Each chip names the protocol the
 * element beside it is **implemented with** — a library fact, not a verification
 * — which is why it never sits on an outcome, a verdict or a receipt's seal.
 */
export type StandardId = keyof typeof operator.standards;

export function StandardChip({ id, className }: { id: StandardId; className?: string }) {
  const { label, what } = operator.standards[id];
  return (
    <span
      title={what}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-full border border-border px-1.5 text-[0.625rem] font-medium tracking-wide text-faint-foreground',
        className,
      )}
    >
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">{what}</span>
    </span>
  );
}
