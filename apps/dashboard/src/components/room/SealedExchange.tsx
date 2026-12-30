import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { PsiState } from '@/lib/session';

/**
 * Private set intersection, drawn as the thing it is: two sets of bytes that
 * neither side can read, and one number coming out of the middle.
 *
 * The tokens are deliberately unresolvable — a repeating pattern, not glyphs,
 * at any zoom in any frame. The number in the centre is the cardinality
 * **before** rounding, and it is rendered inside the requester's own wall and
 * nowhere else: the sponsor never sees it, and the card says so on its face
 * (decision of 2026-12-29, and `CohortResultState` is what the sponsor gets).
 *
 * The responder half of ECDH-PSI produces no count at all, so `side: 'server'`
 * is a finished run with nothing to show rather than a run that did not start
 * (SUP-1284) — the component says which half it ran.
 *
 * How much of it a frame draws is `settled` and the room's width: see the prop.
 */
export function SealedExchange({
  psi,
  selfLabel,
  peerLabel,
  settled = false,
  className,
}: {
  psi: PsiState;
  selfLabel: string;
  peerLabel: string;
  /**
   * The run is over and the exchange is no longer what the frame is about.
   *
   * Settled, the card is one row of facts at **both** widths: the eyebrow, the
   * count, what the count is and where it may be read, and the sentence that
   * says why neither side learned anything else. Unsettled, the drawing is the
   * act's own subject and stays — at 1920. A 1440 frame folds it either way,
   * because the clinic's perimeter cannot hold two sets of tokens and the
   * boundary row at the same time, and the boundary row is the claim (CTO,
   * 2026-12-30; SUP-1337).
   */
  settled?: boolean;
  className?: string;
}) {
  const responder = psi.side === 'server';
  /* Both forms are written out rather than composed, because Tailwind reads
     these class names out of the source and a built-up prefix is not there. */
  const sets = settled ? 'hidden' : '@max-stage/room:hidden';
  const caption = settled
    ? 'mt-0 max-w-none text-left'
    : '@max-stage/room:mt-0 @max-stage/room:max-w-none @max-stage/room:text-left';
  const line = settled
    ? 'flex min-w-0 flex-wrap items-baseline gap-x-2.5 border-0 bg-transparent p-0 shadow-none'
    : '@max-stage/room:flex @max-stage/room:min-w-0 @max-stage/room:flex-wrap @max-stage/room:items-baseline @max-stage/room:gap-x-2.5 @max-stage/room:border-0 @max-stage/room:bg-transparent @max-stage/room:p-0 @max-stage/room:shadow-none';
  const oneColumn = settled ? 'grid-cols-1' : '@max-stage/room:grid-cols-1';
  const oneSpan = settled ? 'col-span-1' : '@max-stage/room:col-span-1';
  return (
    <section
      className={cn(
        '@max-stage/room:gap-2 @max-stage/room:p-2.5 grid gap-3.5 rounded-xl border border-border bg-surface-1 p-4',
        className,
      )}
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.title}</h3>
        {/* On a laptop the note at the foot of the card says this in full, and
            the header's own second line is what pushes it to two rows (SUP-1337). */}
        <p className="@max-stage/room:hidden text-xs text-muted-foreground">{product.sealed.subtitle}</p>
        <p className="ml-auto text-xs text-faint-foreground tabular-nums">
          {product.sealed.roundLabel} {psi.round}/{psi.totalRounds} · {psi.protocol}
        </p>
      </header>

      <div
        className={cn(
          '@max-stage/room:gap-x-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3.5',
          oneColumn,
        )}
      >
        <TokenColumn label={selfLabel} bucket={psi.selfSizeBucket} align="start" className={sets} />
        {responder ? (
          <ResponderTile line={line} caption={caption} />
        ) : (
          <CountTile matches={psi.matches} status={psi.status} line={line} caption={caption} />
        )}
        <TokenColumn label={peerLabel} bucket={psi.peerSizeBucket} align="end" className={sets} />
        <p className={cn('@max-stage/room:text-xs col-span-3 text-sm text-muted-foreground', oneSpan)}>
          {responder ? product.sealed.responderNote : product.sealed.note}
        </p>
      </div>
    </section>
  );
}

function TokenColumn({
  label,
  bucket,
  align,
  className,
}: {
  label: string;
  bucket?: string;
  align: 'start' | 'end';
  className?: string;
}) {
  return (
    <div className={cn('grid min-w-0 gap-1.5', className)}>
      {/* Wrapped, not truncated: at 1440 these two read `Our candida…` and
          `Their regist…`, and whose set is whose is the only thing the label
          carries (SUP-1337). */}
      <p className={cn('text-xs text-balance text-muted-foreground', align === 'end' && 'text-right')}>
        {label}
        {bucket ? <span className="text-faint-foreground"> · {bucket}</span> : null}
      </p>
      {[0, 1, 2, 3, 4].map((row) => (
        <span
          key={row}
          aria-hidden="true"
          className={cn('sealed-tokens h-3.5 rounded-sm', row > 1 && '@max-stage/room:hidden')}
        />
      ))}
      <span className="sr-only">{product.sealed.subtitle}</span>
    </div>
  );
}

/**
 * The one number the protocol produces, with the sentence that bounds where it
 * may be read. Both are required in every state the tile has.
 */
function CountTile({
  matches,
  status,
  line,
  caption,
}: {
  matches?: number;
  status: PsiState['status'];
  line: string;
  caption: string;
}) {
  return (
    /* Where the plinth is a line — settled, or on a laptop — it is the eyebrow,
       the number, what the number is and where it may be read, read left to
       right instead of stacked on a plinth. */
    <div
      className={cn(
        '@max-stage/room:min-w-32 @max-stage/room:gap-0.5 @max-stage/room:px-4 @max-stage/room:py-2 grid min-w-36 justify-items-center gap-1 rounded-xl border border-border-strong bg-surface-1 px-5 py-3.5 shadow-sm',
        line,
      )}
    >
      <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.inCommon}</span>
      {matches === undefined ? (
        <span className="text-2xl font-semibold text-muted-foreground">{status === 'running' ? '…' : '—'}</span>
      ) : (
        <span className="@max-stage/room:text-3xl text-4xl leading-none font-semibold tracking-tight tabular-nums">
          {matches}
        </span>
      )}
      <span className="text-xs text-faint-foreground">{product.sealed.beforeRounding}</span>
      {/* One line where the card has the width for one: at 1920 the sentence
          was wrapped into a 10rem box inside a 42rem card, and the line it cost
          was the bottom of the boundary row below it (SUP-1354). */}
      <span className={cn('mt-1 max-w-52 text-center text-xs text-muted-foreground', caption)}>
        {product.sealed.insideThisPerimeter}
      </span>
    </div>
  );
}

function ResponderTile({ line, caption }: { line: string; caption: string }) {
  return (
    <div
      className={cn(
        '@max-stage/room:max-w-none grid min-w-36 max-w-44 justify-items-center gap-1 rounded-xl border border-border bg-surface-2 px-5 py-3.5',
        line,
      )}
    >
      <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.inCommon}</span>
      <span className="text-2xl font-semibold text-muted-foreground">—</span>
      <span className="text-center text-xs text-muted-foreground">{product.sealed.responderNote}</span>
    </div>
  );
}
