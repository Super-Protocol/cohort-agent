'use client';

import * as Tooltip from '@radix-ui/react-tooltip';
import { cva, type VariantProps } from 'class-variance-authority';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import { type DisplayKind, shortenedLabel } from '@/lib/identifiers';

const identifier = cva(
  'inline-flex items-center rounded-sm font-mono tracking-tight whitespace-nowrap tabular-nums transition-colors',
  {
    variants: {
      tone: {
        neutral: 'bg-surface-2 text-foreground',
        muted: 'bg-transparent text-muted-foreground',
        admitted: 'bg-admitted-surface text-admitted',
        declined: 'bg-declined-surface text-declined',
        blocked: 'bg-blocked-surface text-blocked',
      },
      size: {
        sm: 'px-1.5 py-0.5 text-xs',
        md: 'px-2 py-1 text-sm',
        lg: 'px-2.5 py-1.5 text-lg',
      },
    },
    defaultVariants: { tone: 'neutral', size: 'md' },
  },
);

export interface IdentifierProps extends VariantProps<typeof identifier> {
  /** The full identifier. Shortening happens here, never at the call site. */
  value: string;
  /** Decides how the value is shortened: a digest by its head, a path by its tail. */
  kind: DisplayKind;
  className?: string;
}

/**
 * A shortened machine value that always carries its full form: visible short
 * form, the full value appended for assistive technology and in `title`, a tooltip
 * for the pointer. The trigger is a `button` because a tooltip that only answers to
 * hover is unreachable by keyboard.
 *
 * `kind` decides where the value is cut. A digest keeps its head; a path keeps its
 * tail, because the end of a path is the directory it names (`shortenPath`).
 *
 * The accessible name starts with the visible characters on purpose: a name that
 * replaced them instead of extending them would leave a sighted screen-reader user
 * unable to match what they hear to what they see (axe
 * `label-content-name-mismatch`).
 */
export function Identifier({ value, kind, tone, size, className }: IdentifierProps) {
  const { short, full } = shortenedLabel(value, kind);

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          title={full}
          className={cn(
            identifier({ tone, size }),
            'cursor-default hover:bg-surface-3 focus-visible:ring-0',
            className,
          )}
        >
          <code>{short}</code>
          <span className="sr-only">{` \u2014 ${copy.common.copyValue}: ${full}`}</span>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={6}
          className="z-50 max-w-[32rem] rounded-md border border-border bg-surface-1 px-3 py-2 font-mono text-xs break-all text-foreground shadow-lg"
        >
          {full}
          <Tooltip.Arrow className="fill-surface-1" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Wraps any subtree that contains an `Identifier`. The board mounts one at the root. */
export function IdentifierProvider({ children }: { children: React.ReactNode }) {
  return (
    <Tooltip.Provider delayDuration={120} skipDelayDuration={300}>
      {children}
    </Tooltip.Provider>
  );
}
