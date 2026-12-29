import { cva } from 'class-variance-authority';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { HandshakeStep, HandshakeStepId, StepState } from '@/lib/session';

/**
 * The handshake, as four checks in the order they run.
 *
 * Two rules the design is built on:
 *
 * 1. **A check that never ran is never drawn as failed.** `skipped` is its own
 *    neutral state. A BLOCKED peer shows three resolved checks and one that did
 *    not happen, which is the honest picture of a handshake that stopped.
 * 2. **"Bolts" is a design metaphor and never reaches the screen** (decision of
 *    2026-12-29). Every label a person reads comes from `copy.checks.labels`,
 *    written for somebody who has never heard the word attestation.
 */
const bar = cva('h-2 rounded-full transition-colors', {
  variants: {
    state: {
      pending: 'bg-border-strong',
      active: 'bg-primary',
      pass: 'bg-admitted',
      fail: 'bg-blocked',
      /** Reached, evaluated, and the answer was no. Amber, not red. */
      declined: 'bg-declined',
      skipped: 'bg-border opacity-60',
    },
  },
  defaultVariants: { state: 'pending' },
});

const ORDER: HandshakeStepId[] = ['evidence', 'chain', 'digest', 'boundary'];

/** `declined` is a rendering state, not a protocol one: the engine said no. */
export type CheckState = StepState | 'declined';

export interface FourChecksProps {
  /** Four states, in protocol order. Shorter input is padded with `pending`. */
  states: CheckState[];
  /** `labelled` carries the four names; `bare` is the same row without them. */
  variant?: 'labelled' | 'bare';
  className?: string;
}

export function FourChecks({ states, variant = 'labelled', className }: FourChecksProps) {
  const resolved = ORDER.map((_, index) => states[index] ?? 'pending');
  if (variant === 'bare') {
    return (
      <div className={cn('flex gap-1.5', className)} role="img" aria-label={describe(resolved)}>
        {resolved.map((state, index) => (
          <span key={ORDER[index]} className={cn(bar({ state }), 'flex-1')} />
        ))}
      </div>
    );
  }
  return (
    <ul className={cn('grid grid-cols-4 gap-2.5', className)}>
      {ORDER.map((id, index) => (
        <li key={id} className="grid gap-1.5">
          <span className={bar({ state: resolved[index] })} />
          {/* On a laptop the four names fold away: the row keeps its order and
              its colours, and the card below it already says what happened. */}
          <span
            className={cn(
              '@max-stage/room:hidden text-xs leading-snug',
              resolved[index] === 'skipped' ? 'text-faint-foreground' : 'text-muted-foreground',
            )}
          >
            {product.checks.labels[id]}
          </span>
          <span className="sr-only">{product.checks.state[stateWord(resolved[index])]}</span>
        </li>
      ))}
    </ul>
  );
}

/** The states of a handshake that has not been attempted: four, all pending. */
export const NOT_STARTED: CheckState[] = ['pending', 'pending', 'pending', 'pending'];

/** Project the protocol's own step list onto the four the screen draws. */
export function checkStatesOf(steps: readonly HandshakeStep[], outcome?: string): CheckState[] {
  return ORDER.map((id) => {
    const step = steps.find((candidate) => candidate.id === id);
    if (!step) return 'pending';
    if (step.state === 'fail' && outcome === 'DECLINED') return 'declined';
    return step.state;
  });
}

function stateWord(state: CheckState): keyof typeof product.checks.state {
  return state === 'declined' ? 'fail' : state;
}

function describe(states: CheckState[]): string {
  return ORDER.map(
    (id, index) => `${product.checks.labels[id]}: ${product.checks.state[stateWord(states[index])]}`,
  ).join(', ');
}
