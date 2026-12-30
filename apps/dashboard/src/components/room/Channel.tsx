import { cva } from 'class-variance-authority';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { ChannelState } from '@/lib/room';

/**
 * The connection between two perimeters, drawn as a line that actually spans the
 * gap between them.
 *
 * The first version of this was a short dashed stub with a pill over it, and it
 * read as decoration (CEO, 2026-12-29). A channel is a thing: it runs wall to
 * wall, it is thick enough to see on a still frame, and when it is live an
 * envelope rides along it. Its state is derived from the handshake outcome and
 * never stored — see `channelStateOf`.
 */
const line = cva('channel-line absolute inset-x-0 top-1/2 -translate-y-1/2 rounded-full', {
  variants: {
    state: {
      idle: 'bg-channel-idle opacity-70',
      live: 'bg-channel shadow-[0_0_14px_var(--channel-glow)]',
      declined: 'bg-channel-idle',
      cut: 'bg-blocked',
    },
  },
  defaultVariants: { state: 'idle' },
});

const label = cva('relative z-10 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap', {
  variants: {
    state: {
      idle: 'border-border bg-canvas text-muted-foreground',
      live: 'border-primary-border bg-primary-surface text-primary',
      declined: 'border-declined-border bg-declined-surface text-declined',
      cut: 'border-blocked-border bg-blocked-surface text-blocked',
    },
  },
  defaultVariants: { state: 'idle' },
});

const WORD: Record<ChannelState, string> = {
  idle: product.room.channelIdle,
  live: product.room.channelLive,
  declined: product.room.channelDeclined,
  cut: product.room.channelCut,
};

export interface ChannelProps {
  state: ChannelState;
  /** Hide the label when three channels stack and only one needs naming. */
  showLabel?: boolean;
  /**
   * A message on the wire right now. Rendered as a marker travelling the line;
   * it is only ever set on a live channel, because nothing travels any other.
   */
  carrying?: string;
  className?: string;
}

export function Channel({ state, showLabel = true, carrying, className }: ChannelProps) {
  return (
    <div className={cn('relative flex h-full w-full items-center justify-center', className)}>
      <span className={line({ state })} aria-hidden="true" />
      {state === 'cut' ? <CutMark /> : null}
      {state === 'live' && carrying ? (
        <span className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2" aria-hidden="true">
          <span className="animate-envelope-travel absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border border-primary-border bg-surface-1 px-2 py-0.5 font-mono text-xs font-semibold text-primary shadow-sm">
            {carrying}
          </span>
        </span>
      ) : null}
      {showLabel ? (
        <span className={label({ state })}>{WORD[state]}</span>
      ) : (
        <span className="sr-only">{WORD[state]}</span>
      )}
    </div>
  );
}

/** The break in a cut channel: two ends that do not meet. */
function CutMark() {
  return (
    <span
      className="absolute top-1/2 left-1/2 z-10 channel-cut-mark size-4 -translate-x-1/2 -translate-y-1/2 rotate-45 border-blocked bg-canvas"
      aria-hidden="true"
    />
  );
}
