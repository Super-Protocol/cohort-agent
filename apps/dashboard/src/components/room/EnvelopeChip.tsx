import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * A typed message — the only thing that can cross a boundary.
 *
 * It always names its own schema, because the claim is structural: a message
 * with no field for a record cannot carry one, and the schema name is how a
 * reader checks that. `stamp` is what the gate wrote on it (the admitted `k` and
 * width, or "no records"); `sealed` is a message whose payload is bytes neither
 * side can read, and it is the one variant that never gets a stamp.
 */
const envelope = cva('flex min-w-0 items-center gap-2.5 overflow-hidden rounded-lg border px-3 py-2.5', {
  variants: {
    tone: {
      crossed: 'border-primary-border bg-primary-surface',
      sealed: 'border-border bg-sealed-surface',
      pending: 'border-dashed border-border-strong bg-surface-2',
    },
  },
  defaultVariants: { tone: 'crossed' },
});

export interface EnvelopeChipProps extends VariantProps<typeof envelope> {
  /** `in` points at this perimeter, `out` points away from it. */
  direction: 'in' | 'out';
  /** The A2A schema name, e.g. `CohortResult`. Never translated. */
  schema: string;
  note?: string;
  stamp?: string;
  className?: string;
}

export function EnvelopeChip({ direction, schema, note, stamp, tone, className }: EnvelopeChipProps) {
  return (
    <div className={cn(envelope({ tone }), className)}>
      <Arrow direction={direction} />
      <span className="shrink-0 font-mono text-sm font-semibold">{schema}</span>
      {note ? <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{note}</span> : null}
      {/* The stamp gives way before the schema does: the schema is the claim —
          a message with no field for a record cannot carry one — and a stamp
          that ran past the perimeter's own wall is the cropped frame this
          design exists to remove (SUP-1312). */}
      {stamp ? (
        <span className="ml-auto flex min-w-0 items-center gap-1.5 rounded-full border border-primary-border bg-surface-1 px-2 py-0.5 text-xs font-semibold text-primary">
          <Tick />
          <span className="min-w-0 truncate">{stamp}</span>
        </span>
      ) : null}
    </div>
  );
}

function Arrow({ direction }: { direction: 'in' | 'out' }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 text-muted-foreground">
      {direction === 'out' ? (
        <path
          d="M2.8 8h10M9.2 4.6 12.6 8l-3.4 3.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M13.2 8h-10M6.8 4.6 3.4 8l3.4 3.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function Tick() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.2 8.4 6.3 11.5 12.8 4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
