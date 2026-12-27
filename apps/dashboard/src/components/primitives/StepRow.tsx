import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { StepState } from '@/lib/session';

const TONE: Record<StepState, string> = {
  pending: 'text-faint-foreground',
  active: 'text-primary',
  pass: 'text-admitted',
  fail: 'text-blocked',
  skipped: 'text-faint-foreground',
};

/** State as a shape first, colour second: ring, pulsing ring, tick, cross, dash. */
function StepGlyph({ state }: { state: StepState }) {
  const common = { width: 18, height: 18, viewBox: '0 0 18 18' } as const;
  switch (state) {
    case 'pass':
      return (
        <svg {...common} aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="currentColor" />
          <path
            d="M5 9.2l2.7 2.7L13 6.6"
            stroke="var(--surface-1)"
            strokeWidth="1.8"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'fail':
      return (
        <svg {...common} aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="currentColor" />
          <path d="M6 6l6 6M12 6l-6 6" stroke="var(--surface-1)" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'active':
      return (
        <svg {...common} aria-hidden="true">
          <circle
            cx="9"
            cy="9"
            r="8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="4 3"
            className="animate-channel-flow"
          />
          <circle cx="9" cy="9" r="3" fill="currentColor" />
        </svg>
      );
    case 'skipped':
      return (
        <svg {...common} aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 3" />
          <path d="M6 9h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg {...common} aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
  }
}

export interface StepRowProps {
  label: string;
  state: StepState;
  detail?: string;
  /** Position in the sequence, used for the entrance stagger. */
  index?: number;
  className?: string;
}

export function StepRow({ label, state, detail, index = 0, className }: StepRowProps) {
  return (
    <li
      className={cn('animate-reveal-step flex items-start gap-3', className)}
      style={{ '--reveal-delay': `${index * 60}ms` } as React.CSSProperties}
    >
      <span className={cn('mt-0.5 shrink-0', TONE[state])}>
        <StepGlyph state={state} />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block text-sm leading-snug',
            state === 'pending' || state === 'skipped' ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {label}
        </span>
        {detail ? <span className="mt-0.5 block font-mono text-xs break-words text-blocked">{detail}</span> : null}
      </span>
      <span className="sr-only">{copy.handshake.stepState[state]}</span>
    </li>
  );
}
