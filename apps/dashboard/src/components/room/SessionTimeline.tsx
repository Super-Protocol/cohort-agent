import { ReceiptDocument } from '@/components/primitives/ReceiptDocument';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { SessionEvent } from '@/lib/room';

/**
 * The whole session at once, under the act that is happening now.
 *
 * The audit board showed one act at a time, so a viewer never saw the shape of
 * the session and two thirds of every frame was empty. This rail is the fix: six
 * entries, each one receipt, with what has happened, what is happening and what
 * is still to come all visible in the same frame.
 *
 * Every line comes from the node (`SessionEvent`); the screen composes none of
 * them, which is what keeps the rail receipt-true.
 */
export function SessionTimeline({ events, className }: { events: readonly SessionEvent[]; className?: string }) {
  return (
    <section
      className={cn(
        '@max-stage/room:gap-2 @max-stage/room:px-4 @max-stage/room:py-2.5 flex min-h-0 flex-col gap-2.5 rounded-xl border border-border bg-surface-1 px-4.5 py-3.5',
        className,
      )}
      aria-label={product.room.timelineTitle}
    >
      <header className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.room.timelineTitle}</h2>
        <p className="text-xs text-faint-foreground">{product.room.timelineHint}</p>
      </header>
      {/* A rail with no receipt in it is a rail nothing has reached yet, and it
          says so: an empty band under a session that has clearly happened is
          the "cropped fragment" reading this design exists to remove. */}
      {events.every((event) => event.state === 'next') ? (
        <p className="text-sm text-muted-foreground">
          {product.room.timelineEmpty} · <span className="text-faint-foreground">{product.room.timelineEmptyNote}</span>
        </p>
      ) : null}
      <ol className="relative grid min-h-0 flex-1 auto-cols-fr grid-flow-col">
        <span className="absolute top-3.5 right-3 left-3 h-0.5 bg-border" aria-hidden="true" />
        {/* A step that has not happened is quieter in weight and colour, never in
            opacity: a 45% overlay takes a legible token below 4.5:1, and the
            design check is right to fail that. */}
        {events.map((event) => (
          <li
            key={event.id}
            className="@max-stage/room:gap-1 @max-stage/room:pr-2 relative flex min-w-0 flex-col gap-1.5 pr-3.5"
          >
            <span className={pin(event.state)} aria-hidden="true" />
            {/* A future step has no receipt and no time, because it has not
                happened; a span this release has no sentence for is shown by
                name rather than guessed at. */}
            <p className="h-4 text-xs text-muted-foreground tabular-nums">{event.at ?? ''}</p>
            <p
              className={cn(
                'text-sm leading-snug',
                event.text === undefined && 'font-mono text-xs',
                event.state === 'next' ? 'text-muted-foreground' : 'font-medium',
              )}
            >
              {event.text ?? event.name}
            </p>
            {/* The span name next to the document it names. The sheet is the
                shape the explainer teaches for a receipt (SUP-1327 E4); it
                stays grey here because nothing on this screen has verified
                anything — a verdict is produced on another machine. */}
            {event.receipt ? (
              <p className="flex w-max max-w-full items-center gap-1.5">
                <ReceiptDocument state="claimed" label={product.receipts.document.claimed} />
                {/* The one thing on the rail that keeps an ellipsis: a span name
                    is the longest string in the entry and the shortest to find
                    again — the Receipts screen lists all of them in full. The
                    laptop entry is `pr-2` rather than `pr-3.5` so that more of
                    it fits before the mark appears (SUP-1337). */}
                <span className="min-w-0 truncate rounded-sm border border-border bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                  {event.receipt}
                </span>
              </p>
            ) : null}
            <span className="sr-only">{event.state}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function pin(state: SessionEvent['state']): string {
  return cn(
    'mt-2 size-2.5 rounded-full border-2 bg-surface-1',
    state === 'done' && 'border-admitted bg-admitted',
    state === 'now' && 'border-primary bg-primary shadow-[0_0_0_5px_var(--halo)]',
    state === 'next' && 'border-dashed border-border-strong',
  );
}
