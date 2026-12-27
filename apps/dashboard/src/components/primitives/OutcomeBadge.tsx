import { cva, type VariantProps } from 'class-variance-authority';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { Outcome } from '@/lib/session';

const badge = cva('inline-flex items-center gap-2 rounded-md border font-semibold tracking-wide uppercase', {
  variants: {
    outcome: {
      ADMITTED: 'border-admitted-border bg-admitted-surface text-admitted',
      DECLINED: 'border-declined-border bg-declined-surface text-declined',
      BLOCKED: 'border-blocked-border bg-blocked-surface text-blocked',
    },
    size: {
      md: 'px-2.5 py-1 text-sm',
      lg: 'px-4 py-2 text-xl',
    },
  },
  defaultVariants: { size: 'md' },
});

/**
 * The glyph is what makes the outcome readable without colour: a filled circle,
 * a half circle, a crossed circle. Colour is the second signal, not the only one.
 */
function OutcomeGlyph({ outcome }: { outcome: Exclude<Outcome, 'ERROR'> }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16' } as const;
  if (outcome === 'ADMITTED') {
    return (
      <svg {...common} aria-hidden="true" className="shrink-0">
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path
          d="M4.5 8.2l2.4 2.4 4.6-5"
          stroke="var(--admitted-surface)"
          strokeWidth="1.8"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (outcome === 'DECLINED') {
    return (
      <svg {...common} aria-hidden="true" className="shrink-0">
        <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M4.5 8h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg {...common} aria-hidden="true" className="shrink-0">
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path
        d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6"
        stroke="var(--blocked-surface)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface OutcomeBadgeProps extends Omit<VariantProps<typeof badge>, 'outcome'> {
  outcome: Exclude<Outcome, 'ERROR'>;
  className?: string;
}

export function OutcomeBadge({ outcome, size, className }: OutcomeBadgeProps) {
  const label =
    outcome === 'ADMITTED'
      ? copy.outcome.admitted.label
      : outcome === 'DECLINED'
        ? copy.outcome.declined.label
        : copy.outcome.blocked.label;

  return (
    <span className={cn(badge({ outcome, size }), className)}>
      <OutcomeGlyph outcome={outcome} />
      {label}
    </span>
  );
}
