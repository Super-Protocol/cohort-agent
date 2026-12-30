import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { checkStatesOf, markOf, NOT_STARTED, roleOf } from '@/lib/room';
import type { PeerHandshake } from '@/lib/session';
import { FourChecks } from './FourChecks';
import { Perimeter, PerimeterBody, PerimeterHead } from './Perimeter';

/**
 * A peer organization, as the organization running this screen sees it.
 *
 * Three states, and the first of them is the one SUP-1309 had to invent: before
 * a handshake there is nothing true to say about a peer except that it has a
 * boundary of its own and that four checks are about to run. The audit board
 * showed three identical empty cards there; this shows what is about to happen,
 * which is both honest and different from the other two states at a glance.
 *
 * What is **not** shown before contact is the peer's own boundary: this node
 * does not know it yet, and a screen that guessed it would be inventing a fact.
 */
export function PeerPerimeter({
  peer,
  reason,
  details,
  showIntro,
  footnote,
  variant = 'full',
  className,
}: {
  peer: PeerHandshake;
  /** One sentence, twelve words at most. Everything longer goes in `details`. */
  reason: string;
  /** The engine's own line and the identifiers behind the decision. */
  details?: React.ReactNode;
  /** The four-check explainer, shown once per column rather than on every card. */
  showIntro?: boolean;
  /** One more true thing about this peer, when the act leaves room for it. */
  footnote?: string;
  /**
   * `compact` is a peer that is no longer the subject: once the answer exists,
   * the laboratory that did not answer it is one line, not a card. Its outcome
   * and its reason survive, because a decision never stops being on the screen.
   */
  variant?: 'full' | 'compact';
  className?: string;
}) {
  const contacted = peer.outcome !== undefined;
  const tone =
    peer.outcome === 'ADMITTED'
      ? 'live'
      : peer.outcome === 'DECLINED'
        ? 'declined'
        : peer.outcome === 'BLOCKED'
          ? 'blocked'
          : 'neutral';

  if (variant === 'compact') {
    return (
      <div
        className={cn(
          'flex min-w-0 shrink-0 flex-col gap-2 rounded-xl border border-border bg-surface-1 px-3.5 py-3',
          className,
        )}
      >
        <div className="flex items-center gap-2.5">
          {peer.outcome ? <OutcomeBadge outcome={peer.outcome} /> : null}
          <span className="truncate text-sm font-semibold">{peer.peer.name}</span>
        </div>
        <p className="text-xs text-muted-foreground">{reason}</p>
      </div>
    );
  }

  return (
    <Perimeter
      label={product.room.laboratoryTab}
      tone={tone}
      state={contacted ? 'normal' : 'quiet'}
      className={className}
    >
      <PerimeterHead mark={markOf(peer.peer.name)} name={peer.peer.name} subtitle={roleOf(peer.peer.role, 'we-asked')}>
        {peer.outcome ? (
          <OutcomeBadge outcome={peer.outcome} />
        ) : (
          <span className="rounded-md border border-border bg-surface-2 px-2.5 py-1 text-eyebrow font-semibold tracking-wide text-muted-foreground uppercase">
            {product.outcome.waiting.label}
          </span>
        )}
      </PerimeterHead>
      <PerimeterBody label={peer.peer.name} className="gap-3 pb-4">
        {contacted ? null : <p className="text-sm text-muted-foreground">{product.outcome.waiting.line}</p>}
        {showIntro && !contacted ? <p className="text-xs text-faint-foreground">{product.checks.willRun}</p> : null}
        {/* A handshake that has happened carries the four names at every width
            (CTO, 2026-12-29). A handshake that has not is a preview of four
            checks about to run, and three of those previews stacked in one
            column do not fit a 1440 frame with their names on — so on a laptop
            this one is the bare row, and the sentence above it is what says
            what the four are (SUP-1337). */}
        {contacted ? (
          <FourChecks states={checkStatesOf(peer.steps, peer.outcome)} />
        ) : (
          <>
            <FourChecks states={NOT_STARTED} className="@max-stage/room:hidden" />
            {/* `hidden` first: outside the Session Room there is no container
                named `room` for either query to answer, and the card keeps the
                strip with the names on. */}
            <FourChecks states={NOT_STARTED} variant="bare" className="@max-stage/room:flex hidden" />
          </>
        )}
        {contacted ? <p className="text-base leading-snug">{reason}</p> : null}
        {/* The one more true thing is only ever set once the exchange is over,
            and what it says is what the exchange card says — which is the tier
            a laptop folds away in those acts, for the same reason: at 1440 the
            laboratory's card holds the four names, the decision and this, in
            229px (SUP-1337). The sentence is on the Receipts screen, under
            `psi.run`. At 1920 it stays. */}
        {footnote ? (
          <p className="@max-stage/room:hidden rounded-xl border border-border bg-surface-2 px-3.5 py-3 text-sm text-muted-foreground">
            {footnote}
          </p>
        ) : null}
        {details && contacted ? (
          <details className="@max-stage/room:hidden group">
            <summary className="w-fit cursor-pointer list-none rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-semibold text-muted-foreground">
              {product.room.detailsAction}
            </summary>
            <div className="mt-2.5">{details}</div>
          </details>
        ) : null}
      </PerimeterBody>
    </Perimeter>
  );
}
