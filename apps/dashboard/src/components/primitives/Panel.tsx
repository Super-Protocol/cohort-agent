import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

const panel = cva('rounded-lg border bg-surface-1', {
  variants: {
    tone: {
      neutral: 'border-border',
      admitted: 'border-admitted-border bg-admitted-surface',
      declined: 'border-declined-border bg-declined-surface',
      blocked: 'border-blocked-border bg-blocked-surface',
      primary: 'border-primary-border bg-primary-surface',
    },
    density: {
      comfortable: 'p-6',
      compact: 'p-4',
    },
  },
  defaultVariants: { tone: 'neutral', density: 'comfortable' },
});

export interface PanelProps extends React.HTMLAttributes<HTMLElement>, VariantProps<typeof panel> {
  as?: 'section' | 'article' | 'div';
}

export function Panel({ as: Tag = 'section', tone, density, className, ...rest }: PanelProps) {
  return <Tag className={cn(panel({ tone, density }), className)} {...rest} />;
}

/** The eyebrow of the card hierarchy: xs, uppercase, muted. Always above the title. */
export function Eyebrow({ className, ...rest }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-eyebrow font-medium uppercase text-muted-foreground', className)} {...rest} />;
}

export function PanelTitle({ className, ...rest }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-xl leading-tight font-semibold', className)} {...rest} />;
}

export function PanelSubtitle({ className, ...rest }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm leading-relaxed text-muted-foreground', className)} {...rest} />;
}

/** Label/value row used by every evidence read-out. */
export function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <Eyebrow>{label}</Eyebrow>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  );
}
