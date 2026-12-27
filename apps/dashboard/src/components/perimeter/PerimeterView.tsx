import { Identifier } from '@/components/primitives/Identifier';
import { Eyebrow, PanelSubtitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { CrossingMessage, PerimeterState } from '@/lib/session';

/** Points out of the frame for egress, into it for an admitted inbound message. */
function DirectionGlyph({ direction }: { direction: CrossingMessage['direction'] }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0 text-channel">
      <path
        d={direction === 'out' ? 'M3 10h12M11 6l4 4-4 4' : 'M17 10H5M9 6l-4 4 4 4'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CrossingRow({ message }: { message: CrossingMessage }) {
  const label = message.direction === 'out' ? copy.perimeter.crossedOut : copy.perimeter.crossedIn;

  return (
    <li
      className={cn(
        // The row is wider than the frame it sits in, so it runs through the dashed
        // border and into the reserved lane outside. Its own background paints over
        // the border, which is what makes the boundary look broken at exactly the
        // point where a message went through it. Below @3xl there is no room for the
        // lane, so the row stays inside and the label carries the meaning instead.
        'relative w-full @3xl:w-[calc(100%+17rem)]',
      )}
    >
      <div className="flex min-w-0 items-start gap-3 rounded-md border border-primary-border bg-surface-1 px-3 py-2 shadow-sm">
        <span className="mt-0.5">
          <DirectionGlyph direction={message.direction} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-sm break-all text-foreground">{message.schema}</span>
            <span className="text-eyebrow uppercase text-muted-foreground">{label}</span>
          </span>
          <span className="text-sm leading-snug text-pretty text-foreground">{message.summary}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {message.k !== undefined ? <span className="font-mono">{`k=${message.k}`}</span> : null}
            {message.width !== undefined ? <span className="font-mono">{`width=${message.width}`}</span> : null}
            <Identifier value={message.hash} kind="exchangeHash" tone="muted" size="sm" className="px-0" />
          </span>
        </span>
      </div>
    </li>
  );
}

/**
 * The perimeter scene: a lot of traffic inside the frame, typed messages — and
 * only typed messages — going through it.
 *
 * The arrangement carries the argument. Inside items are bars that stop at the
 * dashed border; a message that crossed is a row that runs through it into the
 * lane outside. Nothing here is decorative: each bar is one kind of activity with
 * its own count, each crossing row is one A2A message with the hash its receipt
 * recorded, and the agent's conclusion is the node's own session state, labelled
 * as such because no receipt carries the text of a model call.
 */
export function PerimeterView({
  state,
  showConclusion = true,
  className,
}: {
  state: PerimeterState;
  /**
   * The conclusion is the hinge of the question scene and is spent by the time the
   * result is on screen; the board drops it there so the answer keeps the room.
   */
  showConclusion?: boolean;
  className?: string;
}) {
  const maxCount = Math.max(1, ...state.inside.map((item) => item.count));

  return (
    <section className={cn('@container flex min-w-0 flex-col gap-4', className)} aria-labelledby="perimeter-title">
      <div className="flex flex-col gap-1">
        <Eyebrow>{copy.perimeter.title}</Eyebrow>
        <h2 id="perimeter-title" className="sr-only">
          {copy.perimeter.title}
        </h2>
        <PanelSubtitle>{copy.perimeter.subtitle}</PanelSubtitle>
      </div>

      {/* The lane outside the frame, reserved so a crossing row has somewhere to go. */}
      <div className="relative min-w-0 @3xl:pr-[18rem]">
        <span className="absolute top-0 right-0 hidden text-eyebrow uppercase text-muted-foreground @3xl:block">
          {copy.perimeter.outsideLabel}
        </span>

        <div className="@container flex min-w-0 flex-col gap-3 rounded-lg border-2 border-dashed border-perimeter bg-perimeter-surface p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Eyebrow>{`${copy.perimeter.insideLabel} — ${state.nodeName}`}</Eyebrow>
            {state.modelCall ? (
              <span className="text-xs text-muted-foreground">
                {`${copy.perimeter.modelCallLabel} · ${state.modelCall.calls}`}
              </span>
            ) : null}
          </div>

          {showConclusion && state.agentConclusion ? (
            <figure className="flex flex-col gap-1 border-l-2 border-border-strong pl-3">
              <Eyebrow>{copy.perimeter.conclusionLabel}</Eyebrow>
              <blockquote className="text-lg leading-snug text-balance text-foreground">
                {state.agentConclusion}
              </blockquote>
              <figcaption className="text-xs leading-relaxed text-pretty text-muted-foreground">
                {copy.perimeter.conclusionNote}
              </figcaption>
            </figure>
          ) : null}

          <ul className="flex flex-col gap-2">
            {state.inside.map((item) => (
              <li
                key={item.kind}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 @lg:grid-cols-[minmax(11rem,max-content)_minmax(0,1fr)_auto]"
              >
                <span className="min-w-0 truncate text-sm text-foreground" title={item.label}>
                  {item.label}
                </span>
                <span className="text-right font-mono text-sm tabular-nums text-muted-foreground @lg:order-last">
                  {item.count}
                </span>
                {/* Below the label until there is room beside it: the bar is the
                    comparison, and a bar squeezed under 60px compares nothing. */}
                <span className="col-span-2 h-2 min-w-0 rounded-full bg-surface-3 @lg:col-span-1" aria-hidden="true">
                  <span
                    className="block h-2 rounded-full bg-sealed/70"
                    style={{ width: `${Math.round((item.count / maxCount) * 100)}%` }}
                  />
                </span>
              </li>
            ))}
          </ul>

          {state.crossing.length === 0 ? (
            <p className="text-sm text-muted-foreground">{copy.perimeter.nothingCrossed}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {state.crossing.map((message) => (
                <CrossingRow key={`${message.direction}-${message.hash}`} message={message} />
              ))}
            </ul>
          )}

          <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
            {copy.perimeter.freeTextNote}
            {state.modelCall ? ` ${copy.perimeter.modelSignerNote}.` : ''}
          </p>
        </div>
      </div>
    </section>
  );
}
