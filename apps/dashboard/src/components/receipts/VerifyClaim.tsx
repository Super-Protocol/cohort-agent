import { ReceiptDocument } from '@/components/primitives/ReceiptDocument';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';

/**
 * What the session is doing, where the verdict goes before there is one.
 *
 * Same banner geometry as {@link VerifyVerdict} — a mark, a headline, a sentence
 * — and deliberately none of its colour: this is not a fourth verdict, it is the
 * state of a session nothing outside it has checked. The mark is the product's
 * own receipt document in its `claimed` state, so the grey seal that every
 * receipt in the list below carries is also the mark on the banner above them.
 * A reader gets the whole distinction from one glance at either.
 *
 * It replaces an empty state that said "No verify run yet" on a live node while
 * the receipt list beside it was filling up (SUP-1355). The sentence is composed
 * from node state by `verifyClaimOf`; this component renders it and adds nothing.
 */
export function VerifyClaim({
  headline,
  note,
  className,
}: {
  /** `Session running · 47 receipts written so far`, out of `verifyClaimOf`. */
  headline: string;
  note: string;
  className?: string;
}) {
  return (
    <section className={cn('flex items-center gap-5 rounded-xl border border-border bg-surface-2 p-5', className)}>
      <span className="flex size-13 shrink-0 items-center justify-center rounded-md border border-border bg-surface-1">
        <ReceiptDocument size="md" state="claimed" label={product.receipts.claim.document} />
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">{headline}</h1>
        <p className="mt-1.5 max-w-[86ch] text-base text-muted-foreground">{note}</p>
      </div>
    </section>
  );
}
