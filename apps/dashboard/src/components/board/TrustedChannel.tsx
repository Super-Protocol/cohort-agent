import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';

/**
 * The pinned channel between two attested nodes. A dotted line, animated only
 * while traffic is actually on it, with the label spelled out — a line alone would
 * be decoration, and the claim it stands for is specific.
 */
export function TrustedChannel({
  active,
  orientation = 'horizontal',
  className,
}: {
  active: boolean;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}) {
  const label = active ? copy.node.channelEstablished : copy.node.channelPending;

  if (orientation === 'vertical') {
    return (
      <div className={cn('flex flex-col items-center gap-2 py-2', className)} role="presentation">
        <svg
          width="16"
          height="64"
          viewBox="0 0 16 64"
          aria-hidden="true"
          className={active ? 'text-channel' : 'text-border-strong'}
        >
          <path
            d="M8 2v60"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="6 5"
            className={active ? 'animate-channel-flow' : undefined}
          />
        </svg>
        <span className="text-eyebrow text-center uppercase text-muted-foreground">{label}</span>
      </div>
    );
  }

  return (
    <div className={cn('flex min-w-0 flex-col items-center justify-center gap-2 px-2', className)} role="presentation">
      <svg
        viewBox="0 0 160 16"
        preserveAspectRatio="none"
        aria-hidden="true"
        className={cn('h-4 w-full', active ? 'text-channel' : 'text-border-strong')}
      >
        <path
          d="M2 8h156"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="6 5"
          className={active ? 'animate-channel-flow' : undefined}
        />
      </svg>
      <span className="text-eyebrow text-center uppercase text-muted-foreground">{label}</span>
    </div>
  );
}
