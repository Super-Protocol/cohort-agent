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
 *
 * ## The glow (SUP-1334)
 *
 * Denis chose the glowing core over the drawn robot on 2026-12-29, and asked for
 * nothing beyond "the glow matching the explainer's intensity when the
 * Videographer's kit lands". So this is the same object the film shows and the
 * change is the lighting: the core is lit **from inside** — a falloff around it
 * (`--agent-glow`), not a lamp on it — with the kit's shell ring and its three
 * motes in orbit while the agent is working.
 */
const orb = cva('relative shrink-0 rounded-full', {
  variants: {
    state: {
      waiting: 'bg-radial-[at_34%_30%] from-border-strong to-muted-foreground',
      thinking:
        'bg-radial-[at_34%_30%] from-agent-core-2 to-agent-core shadow-[0_0_0_8px_var(--agent-ring),0_0_28px_6px_var(--agent-glow)] animate-agent-breath',
      settled:
        'bg-radial-[at_34%_30%] from-agent-core-2 to-agent-core shadow-[0_0_0_6px_var(--agent-ring),0_0_18px_3px_var(--agent-glow)]',
    },
    /* One step smaller on a laptop, which is the room giving its height back
       where a shape costs the most of it and carries no text (SUP-1337). */
    size: {
      sm: 'size-11',
      md: '@max-stage/room:size-11 size-14',
      lg: '@max-stage/room:size-14 size-16',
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
      {/* The kit's shell and its motes. They turn only while the agent is
          working, because motion on this frame means one thing — something is
          happening inside a perimeter that nobody outside it can see. */}
      {state === 'thinking' ? <Motes /> : null}
    </span>
  );
}

/** Three motes on a shell, going round the core at the kit's own rate. */
function Motes() {
  return (
    <span className="animate-agent-orbit absolute -inset-1.5 rounded-full border border-agent-ring" aria-hidden="true">
      {MOTES.map((position) => (
        <span
          key={position.at}
          className="absolute size-1 rounded-full bg-agent-core-2"
          style={{ top: position.top, left: position.left }}
        />
      ))}
    </span>
  );
}

/** Evenly spaced on the shell: 90°, 210° and 330°, as `agent.svg` places them. */
const MOTES = [
  { at: 90, top: '-0.125rem', left: 'calc(50% - 0.125rem)' },
  { at: 210, top: 'calc(75% - 0.125rem)', left: 'calc(93.3% - 0.125rem)' },
  { at: 330, top: 'calc(75% - 0.125rem)', left: 'calc(6.7% - 0.125rem)' },
];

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
  detailClassName,
}: Omit<AgentOrbProps, 'label'> & {
  /** Whose agent this is. Not rendered; it names the orb for assistive tech. */
  name: string;
  title: string;
  detail?: string;
  titleClassName?: string;
  /** Lets a caller fold the second line where the frame has no room for it. */
  detailClassName?: string;
}) {
  return (
    <div className="flex items-center gap-3.5">
      <AgentOrb state={state} size={size} label={`${name}: ${title}`} />
      <div className="min-w-0">
        <p className={cn('text-base leading-tight font-semibold', titleClassName)}>{title}</p>
        {detail ? <p className={cn('mt-1 text-sm text-muted-foreground', detailClassName)}>{detail}</p> : null}
      </div>
    </div>
  );
}
