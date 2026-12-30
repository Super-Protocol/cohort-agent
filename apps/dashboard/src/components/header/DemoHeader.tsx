import { SyntheticDataBadge } from '@/components/primitives/SyntheticDataBadge';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { SessionHeaderState } from '@/lib/session';
import { PinnedDigest } from './PinnedDigest';
import { UtcClock } from './UtcClock';

function nodeClock(observedAt: string | undefined): Date | undefined {
  if (observedAt === undefined) return undefined;
  const at = new Date(observedAt);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

export interface DemoHeaderProps {
  state: SessionHeaderState;
  /** Frozen clock for stories and for the design check. */
  now?: Date;
  className?: string;
}

/**
 * The only element that is on screen for the whole recording: the UTC clock, the
 * elapsed counter, the two pinned digests, the synthetic-data marker. The playback
 * indicator appears only while a segment is actually sped up, and the storyboard
 * uses it in exactly one scene.
 */
export function DemoHeader({ state, now, className }: DemoHeaderProps) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-end justify-between gap-x-10 gap-y-4 border-b border-border bg-surface-1 px-8 py-5',
        className,
      )}
    >
      <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
        {/* The node's clock when it last answered, or a frozen one in stories.
            With neither, `UtcClock` falls back to the browser's — which is the
            case only before the first event has arrived. */}
        <UtcClock startedAt={state.startedAt} now={now ?? nodeClock(state.observedAt)} />
        {state.speedFactor ? (
          <div className="flex flex-col">
            <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.speedLabel}</span>
            <span className="font-mono text-xl leading-tight tabular-nums text-primary">{`×${state.speedFactor}`}</span>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col">
          <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.sessionLabel}</span>
          {/* Whole, never shortened: a session id is a name somebody chose
              (`s-${pack.organization}`, `COHORT_SESSION_ID`), not a hash. Drawn as a
              span id it was cut to eight characters and grouped in fours, so `s-cohort`
              read `s-co hort` and the one place a viewer reads which session they are
              looking at showed a string no session is called (SUP-1350). Same rule as
              the receipt attribute that is not a digest: shown whole, because a long
              value wraps and a shortened one misleads (SUP-1349). */}
          <span className="font-mono text-xs tracking-tight break-all text-muted-foreground">{state.sessionId}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.pinnedLabel}</span>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            {state.pinned.map((entry) => (
              <PinnedDigest key={entry.name} name={entry.name} digest={entry.digest} cloudBuild={entry.cloudBuild} />
            ))}
          </div>
        </div>
        <SyntheticDataBadge />
      </div>
    </header>
  );
}
