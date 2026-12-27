import { Identifier } from '@/components/primitives/Identifier';
import { SyntheticDataBadge } from '@/components/primitives/SyntheticDataBadge';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { SessionHeaderState } from '@/lib/session';
import { PinnedDigest } from './PinnedDigest';
import { UtcClock } from './UtcClock';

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
        <UtcClock startedAt={state.startedAt} now={now} />
        {state.speedFactor ? (
          <div className="flex flex-col">
            <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.speedLabel}</span>
            <span className="font-mono text-xl leading-tight tabular-nums text-primary">{`×${state.speedFactor}`}</span>
          </div>
        ) : null}
        <div className="flex flex-col">
          <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.sessionLabel}</span>
          <Identifier value={state.sessionId} kind="spanId" tone="muted" size="sm" className="px-0" />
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
