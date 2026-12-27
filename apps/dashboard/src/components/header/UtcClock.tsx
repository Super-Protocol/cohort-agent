'use client';

import { useEffect, useState } from 'react';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import { formatElapsed, formatUtc } from '@/lib/identifiers';

export interface UtcClockProps {
  /** Session start, ISO 8601. The elapsed counter runs from here. */
  startedAt: string;
  /**
   * Frozen clock. Omitted in the app, set in stories and in the design check so a
   * screenshot of this component is the same screenshot tomorrow.
   */
  now?: Date;
  className?: string;
}

/** Same width as a rendered value, so the first paint does not move the layout. */
const PLACEHOLDER_UTC = '\u2014'.repeat(20);
const PLACEHOLDER_ELAPSED = '\u2014\u2014:\u2014\u2014';

export function UtcClock({ startedAt, now, className }: UtcClockProps) {
  /**
   * `null` until the component has mounted, unless a story froze the clock.
   *
   * Reading the real clock during render would put the build-time moment in the
   * prerendered HTML and make React replace it on hydration — on a statically
   * exported page that is a visible jump from a stale time, and a hydration
   * mismatch warning underneath it. A placeholder for one frame is the honest
   * version: the dashboard shows the node's time or it shows nothing.
   */
  const [tick, setTick] = useState<Date | null>(() => now ?? null);

  useEffect(() => {
    if (now) {
      setTick(now);
      return;
    }
    setTick(new Date());
    const id = window.setInterval(() => setTick(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [now]);

  const elapsedSeconds = tick ? (tick.getTime() - new Date(startedAt).getTime()) / 1000 : 0;

  return (
    <div className={cn('flex items-baseline gap-6', className)}>
      <div className="flex flex-col">
        <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.clockLabel}</span>
        <time
          dateTime={tick ? tick.toISOString() : undefined}
          className={cn(
            'font-mono text-xl leading-tight tabular-nums',
            tick ? 'text-foreground' : 'text-faint-foreground',
          )}
        >
          {tick ? formatUtc(tick) : PLACEHOLDER_UTC}
        </time>
      </div>
      <div className="flex flex-col">
        <span className="text-eyebrow font-medium uppercase text-muted-foreground">{copy.header.elapsedLabel}</span>
        <span
          className={cn(
            'font-mono text-xl leading-tight tabular-nums',
            tick ? 'text-foreground' : 'text-faint-foreground',
          )}
        >
          {tick ? formatElapsed(elapsedSeconds) : PLACEHOLDER_ELAPSED}
        </span>
      </div>
    </div>
  );
}
