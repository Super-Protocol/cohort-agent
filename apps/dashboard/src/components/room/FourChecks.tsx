import { cva } from 'class-variance-authority';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { CHECK_ORDER, type CheckState } from '@/lib/room';
import type { HandshakeStepId } from '@/lib/session';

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
 *
 * SUP-1334 adds the kit's third rule: **an outcome is the check a handshake
 * stopped at**, so the check that stopped it is ringed — amber for a refusal at
 * the boundary, a double red ring for a handshake that stopped before it
 * (`four-checks.svg`). Colour alone already carried this and colour alone is
 * also the one channel a viewer may not have; the ring is the shape that says
 * *here*, and it is what the explainer draws at the same moment.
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

export interface FourChecksProps {
  /** Four states, in protocol order. Shorter input is padded with `pending`. */
  states: CheckState[];
  /** `labelled` carries the four names; `bare` is the same row without them. */
  variant?: 'labelled' | 'bare';
  /**
   * A second line under a check's name, by check id.
   *
   * For the row that is **not** a handshake. On the operator console's peer card
   * a public fetch can answer two of the four checks and the other two are grey
   * — and two full bars beside two empty ones read as *two of four failed* to
   * anybody who does not stop to read the paragraph underneath. A word under
   * each grey bar is what turns "not passed" into "not yet": `Your decision`,
   * `At handshake` (SUP-1389).
   *
   * It lives here rather than beside the strip because the four names are laid
   * out by this component's own grid, which folds to two columns below 17rem. A
   * second row of labels drawn outside it would be aligned by matching the
   * classnames by eye, and would stop folding with the bars the moment either
   * one changed. A row given no notes is byte-for-byte the row every other
   * screen has always drawn.
   */
  notes?: Partial<Record<HandshakeStepId, string>>;
  className?: string;
}

export function FourChecks({ states, variant = 'labelled', notes, className }: FourChecksProps) {
  const resolved = CHECK_ORDER.map((_, index) => states[index] ?? 'pending');
  if (variant === 'bare') {
    return (
      <div className={cn('flex gap-1.5', className)} role="img" aria-label={describe(resolved)}>
        {resolved.map((state, index) => (
          <span key={CHECK_ORDER[index]} className="relative flex-1">
            <span className={cn(bar({ state }), 'block')} />
            <StopRing state={state} />
          </span>
        ))}
      </div>
    );
  }
  /* The names answer to the width of the strip itself and to nothing else.
     They used to fold away below the Session Room's laptop breakpoint, which
     took them off the 1440 frame entirely — and the four names are the one
     thing on that frame a non-engineer reads (SUP-1337). A strip too narrow
     for four columns of text gets two rows of two instead, so every bar keeps
     the name that belongs to it at every width the product is used at. */
  return (
    <div className={cn('@container/checks', className)}>
      <ul className="@max-[17rem]/checks:grid-cols-2 grid grid-cols-4 gap-x-2.5 gap-y-2">
        {CHECK_ORDER.map((id, index) => (
          <li key={id} className="grid content-start gap-1.5">
            <span className="relative block">
              <span className={cn(bar({ state: resolved[index] }), 'block')} />
              <StopRing state={resolved[index]} />
            </span>
            <span
              className={cn(
                'text-xs leading-snug',
                resolved[index] === 'skipped' ? 'text-faint-foreground' : 'text-muted-foreground',
              )}
            >
              {product.checks.labels[id]}
            </span>
            {notes?.[id] === undefined ? null : (
              <span className="text-xs leading-snug font-medium text-faint-foreground">{notes[id]}</span>
            )}
            <span className="sr-only">{product.checks.state[stateWord(resolved[index])]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The ring around the check a handshake stopped at.
 *
 * One ring for a refusal — the two sides did verify each other and the boundary
 * said no — and a second, wider one for a handshake that stopped before the
 * boundary was ever reached. That is `four-checks.svg`'s own distinction, and it
 * is the one a reader needs: DECLINED and BLOCKED are not the same event.
 */
function StopRing({ state }: { state: CheckState }) {
  if (state !== 'fail' && state !== 'declined') return null;
  const tone = state === 'fail' ? 'border-blocked' : 'border-declined';
  return (
    <>
      <span
        className={cn(
          'animate-check-ring pointer-events-none absolute -inset-x-1 -inset-y-1 rounded-full border',
          tone,
        )}
        aria-hidden="true"
      />
      {state === 'fail' ? (
        <span
          className={cn(
            'animate-check-ring pointer-events-none absolute -inset-x-2.5 -inset-y-2 rounded-full border opacity-55',
            tone,
          )}
          aria-hidden="true"
        />
      ) : null}
    </>
  );
}

function stateWord(state: CheckState): keyof typeof product.checks.state {
  return state === 'declined' ? 'fail' : state;
}

function describe(states: CheckState[]): string {
  return CHECK_ORDER.map(
    (id, index) => `${product.checks.labels[id]}: ${product.checks.state[stateWord(states[index])]}`,
  ).join(', ');
}
