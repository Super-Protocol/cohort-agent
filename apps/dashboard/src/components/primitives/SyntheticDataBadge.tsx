'use client';

import * as Tooltip from '@radix-ui/react-tooltip';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';

/**
 * Every file under `data/synthetic/` carries a SYNTHETIC DATA marker (ADR-007
 * item 8) and the dashboard carries it too. It sits in the persistent header, so
 * there is no frame of the recording in which it is absent.
 */
export function SyntheticDataBadge({ className }: { className?: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-describedby={undefined}
          className={cn(
            'inline-flex cursor-default items-center gap-2 rounded-md border border-synthetic-border bg-synthetic-surface px-2.5 py-1',
            'text-eyebrow font-semibold uppercase text-synthetic',
            className,
          )}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="shrink-0">
            <path
              d="M5.5 1.5h3M7 1.5v4.2L3.4 11.3A1.2 1.2 0 0 0 4.4 13h5.2a1.2 1.2 0 0 0 1-1.7L7 5.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {copy.header.syntheticBadge}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={6}
          className="z-50 max-w-80 rounded-md border border-border bg-surface-1 px-3 py-2 text-xs leading-relaxed text-foreground shadow-lg"
        >
          {copy.header.syntheticTooltip}
          <Tooltip.Arrow className="fill-surface-1" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
