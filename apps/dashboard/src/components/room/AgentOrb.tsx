import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * The agent itself.
 *
 * It is the only element on the frame that moves on its own, and it moves for
 * exactly one reason: to say that something is happening inside a perimeter that
 * nobody outside it can see. A viewer who reads nothing on the screen should
 * still be able to point at the organization that is working.
 *
 * `thinking` breathes and pulses a ring; `waiting` and `settled` are still.
 * Under `prefers-reduced-motion` both animations stop (globals.css) and the
 * state is still readable, because the colour of the core carries it too.
 */
const orb = cva('relative shrink-0 rounded-full', {
  variants: {
    state: {
      waiting: 'bg-radial-[at_34%_30%] from-border-strong to-muted-foreground',
      thinking:
        'bg-radial-[at_34%_30%] from-agent-core-2 to-agent-core shadow-[0_0_0_8px_var(--agent-ring)] animate-agent-breath',
      settled: 'bg-radial-[at_34%_30%] from-agent-core-2 to-agent-core shadow-[0_0_0_6px_var(--agent-ring)]',
    },
    size: {
      sm: 'size-11',
      md: 'size-14',
      lg: 'size-16',
    },
  },
  defaultVariants: { state: 'waiting', size: 'md' },
});

export interface AgentOrbProps extends VariantProps<typeof orb> {
  /** What this agent is doing, for a reader who cannot see the animation. */
  label: string;
  className?: string;
}

export function AgentOrb({ state, size, label, className }: AgentOrbProps) {
  return (
    <span className={cn(orb({ state, size }), className)} role="img" aria-label={label}>
      {state === 'thinking' ? (
        <span
          className="absolute -inset-3 rounded-full border border-agent-ring animate-agent-pulse"
          aria-hidden="true"
        />
      ) : (
        <span
          className={cn(
            'absolute -inset-3 rounded-full border',
            state === 'settled' ? 'border-agent-ring' : 'border-border',
          )}
          aria-hidden="true"
        />
      )}
    </span>
  );
}

/**
 * The orb with what the agent is doing.
 *
 * The visible first line is the *activity*, not the organization's name: the
 * perimeter already says whose agent this is, and a second copy of the name was
 * the loudest redundancy on the first hi-fi frame. The name survives in the
 * accessible label, where it is the thing that disambiguates five orbs.
 */
export function Agent({
  state,
  size,
  name,
  title,
  detail,
  titleClassName,
}: Omit<AgentOrbProps, 'label'> & {
  /** Whose agent this is. Not rendered; it names the orb for assistive tech. */
  name: string;
  title: string;
  detail?: string;
  titleClassName?: string;
}) {
  return (
    <div className="flex items-center gap-3.5">
      <AgentOrb state={state} size={size} label={`${name}: ${title}`} />
      <div className="min-w-0">
        <p className={cn('text-base leading-tight font-semibold', titleClassName)}>{title}</p>
        {detail ? <p className="mt-1 text-sm text-muted-foreground">{detail}</p> : null}
      </div>
    </div>
  );
}
