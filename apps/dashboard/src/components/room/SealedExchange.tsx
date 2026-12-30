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
 * Whether a short frame draws this card at all is the room's decision, not this
 * component's: `SessionRoom` folds it away on a laptop once the act has moved
 * past the exchange, because at 1440 the clinic's perimeter cannot hold it and
 * the boundary row at the same time (SUP-1337).
 */
export function SealedExchange({
  psi,
  selfLabel,
  peerLabel,
  className,
}: {
  psi: PsiState;
  selfLabel: string;
  peerLabel: string;
  className?: string;
}) {
  const responder = psi.side === 'server';
  return (
    <section
      className={cn(
        '@max-stage/room:gap-2.5 @max-stage/room:p-2.5 grid gap-3.5 rounded-xl border border-border bg-surface-1 p-4',
        className,
      )}
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.title}</h3>
        <p className="text-xs text-muted-foreground">{product.sealed.subtitle}</p>
        <p className="ml-auto text-xs text-faint-foreground tabular-nums">
          {product.sealed.roundLabel} {psi.round}/{psi.totalRounds} · {psi.protocol}
        </p>
      </header>

      <div className="@max-stage/room:gap-x-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3.5">
        <TokenColumn label={selfLabel} bucket={psi.selfSizeBucket} align="start" />
        {responder ? <ResponderTile /> : <CountTile matches={psi.matches} status={psi.status} />}
        <TokenColumn label={peerLabel} bucket={psi.peerSizeBucket} align="end" />
        <p className="@max-stage/room:text-xs col-span-3 text-sm text-muted-foreground">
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
function CountTile({ matches, status }: { matches?: number; status: PsiState['status'] }) {
  return (
    <div className="@max-stage/room:min-w-32 @max-stage/room:gap-0.5 @max-stage/room:px-4 @max-stage/room:py-2 grid min-w-36 justify-items-center gap-1 rounded-xl border border-border-strong bg-surface-1 px-5 py-3.5 shadow-sm">
      <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.inCommon}</span>
      {matches === undefined ? (
        <span className="text-2xl font-semibold text-muted-foreground">{status === 'running' ? '…' : '—'}</span>
      ) : (
        <span className="@max-stage/room:text-3xl text-4xl leading-none font-semibold tracking-tight tabular-nums">
          {matches}
        </span>
      )}
      <span className="text-xs text-faint-foreground">{product.sealed.beforeRounding}</span>
      <span className="@max-stage/room:max-w-56 mt-1 max-w-40 text-center text-xs text-muted-foreground">
        {product.sealed.insideThisPerimeter}
      </span>
    </div>
  );
}

function ResponderTile() {
  return (
    <div className="grid min-w-36 max-w-44 justify-items-center gap-1 rounded-xl border border-border bg-surface-2 px-5 py-3.5">
      <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.sealed.inCommon}</span>
      <span className="text-2xl font-semibold text-muted-foreground">—</span>
      <span className="text-center text-xs text-muted-foreground">{product.sealed.responderNote}</span>
    </div>
  );
}
