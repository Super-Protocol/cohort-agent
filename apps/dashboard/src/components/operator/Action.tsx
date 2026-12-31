import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * The console's one button.
 *
 * Until this release every button on these screens was a line of utilities
 * written at the call site, which was fine while there were three of them and all
 * three were decorative (SUP-1344). The operator console has a button per flow
 * and each one *does* something, so the two shapes a reader has to tell apart —
 * the action that signs and the action that does not — are a variant here rather
 * than a classname somebody matched by eye.
 *
 * `tone="signing"` is the only filled one. One filled button per screen, and it
 * is always the one that makes the node sign something: a person who learns that
 * on the boundary screen knows what the filled button on the peers screen will
 * do before they read it.
 */
const action = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-[0.5625rem] px-3.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60',
  {
    variants: {
      tone: {
        /** Makes the node sign something. Filled, and the only filled one. */
        signing: 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        /** Reads, navigates, discards a draft. */
        quiet: 'border border-border-strong bg-surface-1 hover:bg-surface-2',
        /** Takes something away: revoke, rotate, stop. */
        undo: 'border border-blocked-border bg-blocked-surface text-blocked hover:bg-blocked-surface/70',
      },
      size: {
        md: 'h-9',
        lg: 'h-11 px-5 text-base',
      },
    },
    defaultVariants: { tone: 'quiet', size: 'md' },
  },
);

export interface ActionProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof action> {}

export function Action({ tone, size, className, type = 'button', ...rest }: ActionProps) {
  return <button type={type} className={cn(action({ tone, size }), className)} {...rest} />;
}

/** The same shape for something that navigates rather than acts. */
export function ActionLink({
  tone,
  size,
  className,
  ...rest
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & VariantProps<typeof action>) {
  return <a className={cn(action({ tone, size }), className)} {...rest} />;
}
