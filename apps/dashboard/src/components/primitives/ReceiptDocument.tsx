import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * A receipt, drawn as the thing it is: a small document.
 *
 * Denis approved the shape on the explainer's round-two stills (E4, 2026-12-29)
 * and the CTO carried it into the product the same evening: *a sheet, text-like
 * strokes, a seal mark, a drawn edge*. This is that object at product scale, and
 * it is the one shape in the Session Room timeline, in Receipts and in Verify,
 * so a viewer who learns it in the film meets the same thing in the app.
 *
 * ## Two rules it keeps
 *
 * **The strokes are never glyphs.** They are a background pattern (`.receipt-sheet`),
 * at a size where no zoom resolves them into words. A receipt's actual bytes are
 * the Receipts view's third column, where they are the content rather than a
 * picture of content — drawing fake text on a tile that sits next to real
 * attributes would be the one place this product invented something.
 *
 * **Grey while it is only claimed, green once verify has read it.** The seal is
 * the whole distinction: a node writes a receipt and that is a claim; `verify`
 * running on a machine that was not part of the session is what turns it into a
 * fact. A tile that sealed itself green on the node's say-so would be the screen
 * asserting the one thing it is not entitled to assert.
 */
const sheet = cva('receipt-sheet relative shrink-0 rounded-[3px] border', {
  variants: {
    state: {
      /** Written, and nobody outside the session has checked it. */
      claimed: 'border-document-edge',
      /** `verify` read this receipt and it held. */
      verified: 'border-seal-verified',
      /** No receipt here yet — the step has not happened. */
      awaited: 'border-dashed border-border-strong bg-none',
    },
    size: {
      sm: 'h-4.5 w-3.5',
      md: 'h-6 w-4.5',
    },
  },
  defaultVariants: { state: 'claimed', size: 'sm' },
});

export interface ReceiptDocumentProps extends VariantProps<typeof sheet> {
  /**
   * What this document is, for a reader who cannot see it.
   *
   * Required rather than optional: the tile carries a real distinction — claimed
   * against verified — and a decorative `aria-hidden` sheet would hide it from
   * exactly the reader who cannot get it from the colour of an edge.
   */
  label: string;
  className?: string;
}

export function ReceiptDocument({ state, size, label, className }: ReceiptDocumentProps) {
  return (
    <span className={cn(sheet({ state, size }), className)} role="img" aria-label={label}>
      {state === 'awaited' ? null : <Seal verified={state === 'verified'} />}
    </span>
  );
}

/** The mark in the corner. A seal, not a tick: it is pressed into the sheet. */
function Seal({ verified }: { verified: boolean }) {
  return (
    <span
      className={cn('absolute right-0.5 bottom-0.5 size-1.5 rounded-full', verified ? 'bg-seal-verified' : 'bg-seal')}
      aria-hidden="true"
    />
  );
}
