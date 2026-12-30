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
      {/* What crosses a channel is the envelope, not its name.
          The marker used to be the schema in a box, and a box of text is wider
          than the 8 rem lane it travels: in the answer frame it rode out of the
          channel and sat half-cropped on the Clinic's wall. The kit's own answer
          is better than clipping it — an envelope crossing a channel is drawn as
          an envelope, and it names its schema once it is inside a wall, on the
          `EnvelopeChip` that is already there. The name stays in the accessible
          one, where it is what distinguishes two channels. */}
      {state === 'live' && carrying ? (
        <span className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
          <span className="animate-envelope-travel absolute top-1/2 -translate-x-1/2 -translate-y-1/2">
            <TravellingEnvelope schema={carrying} />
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

/**
 * The envelope on the wire: the kit's card with three bars, riding the line.
 *
 * Three bars and never prose — the claim is structural, and a shape with three
 * typed fields in it is the claim drawn. It is 1.5 rem across, so it is whole at
 * every point of a lane a third of that wide at its narrowest.
 */
function TravellingEnvelope({ schema }: { schema: string }) {
  return (
    <span
      role="img"
      aria-label={schema}
      className="flex size-6 items-center justify-center rounded-md border border-primary-border bg-surface-1 shadow-sm"
    >
      <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" className="text-primary">
        <rect x="0.7" y="0.7" width="12.6" height="12.6" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <g fill="currentColor">
          <rect x="3.2" y="3.6" width="7.6" height="1.2" rx="0.6" />
          <rect x="3.2" y="6.4" width="5.2" height="1.2" rx="0.6" />
          <rect x="3.2" y="9.2" width="6.4" height="1.2" rx="0.6" />
        </g>
      </svg>
    </span>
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
