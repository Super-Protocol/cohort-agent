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
 *
 * The leading glyph is the kit's envelope (`envelope.svg`, SUP-1310): a card
 * with **three bars, never prose**. It is the same object the explainer carries
 * across a channel, so the shape a viewer learns in the film is the shape they
 * meet in the product. A sealed envelope's bars are dots instead, for the same
 * reason a sealed token's are: there is nothing on it to read.
 */
const envelope = cva(
  '@container/chip @max-stage/room:gap-y-0.5 @max-stage/room:py-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border px-3 py-2.5',
  {
    variants: {
      tone: {
        crossed: 'border-primary-border bg-primary-surface',
        sealed: 'border-border bg-sealed-surface',
        pending: 'border-dashed border-border-strong bg-surface-2',
      },
    },
    defaultVariants: { tone: 'crossed' },
  },
);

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
  /* A node that writes no `message.summary` gets the schema name back as the
     summary (`session-projection.service.ts`), and the chip then said
     "LabRequest LabRequest". A note that only repeats the schema is not a note. */
  const caption = note === undefined || note === schema ? undefined : note;
  return (
    <div className={cn(envelope({ tone }), className)}>
      <Envelope direction={direction} sealed={tone === 'sealed'} />
      <span className="shrink-0 font-mono text-sm font-semibold">{schema}</span>
      {/* The summary is the first thing the chip gives up, and it gives up all
          of it: in a narrow column it had 44px of a 363px sentence, and later
          19px of one — `CohortCriteria W…` — which is not a summary (SUP-1337).
          Below 16rem of chip it is not drawn at all; above it, `min-w-28` is
          the width it will not go under, so the stamp wraps to a line of its
          own before the summary is cut to a letter. The same words are on the
          rail and on the receipt; the schema and the stamp are the claims and
          they stay. */}
      {caption ? (
        <span className="@max-[16rem]/chip:hidden min-w-28 flex-1 truncate text-xs text-muted-foreground">
          {caption}
        </span>
      ) : null}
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

/**
 * The kit's envelope, at chip size: a card with three bars, and the arrow that
 * says which wall it went through.
 *
 * The bars are the typed fields. A sealed envelope draws dots in their place —
 * the same rule the sealed tokens follow, because a bar is the shape a readable
 * field has and this payload has nothing readable in it.
 */
function Envelope({ direction, sealed }: { direction: 'in' | 'out'; sealed: boolean }) {
  /* 14px tall, which is what the arrow it replaces was: the chip's own height is
     what decides whether the last envelope in a perimeter is inside its wall or
     cut off by it, and a taller glyph pushed `CohortResult` through the floor of
     the Clinic in the answer frame. */
  return (
    <svg width="24" height="14" viewBox="0 0 24 14" aria-hidden="true" className="shrink-0">
      <rect
        x="0.65"
        y="0.65"
        width="12.7"
        height="12.7"
        rx="2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        className={sealed ? 'text-sealed' : 'text-primary'}
      />
      <g className={sealed ? 'text-sealed' : 'text-muted-foreground'} fill="currentColor">
        {sealed ? (
          <>
            <circle cx="4.2" cy="4.4" r="0.85" />
            <circle cx="7" cy="7" r="0.85" />
            <circle cx="9.8" cy="4.4" r="0.85" />
            <circle cx="4.2" cy="9.6" r="0.85" />
            <circle cx="9.8" cy="9.6" r="0.85" />
          </>
        ) : (
          <>
            <rect x="3.2" y="3.6" width="7.6" height="1.2" rx="0.6" />
            <rect x="3.2" y="6.4" width="5.2" height="1.2" rx="0.6" />
            <rect x="3.2" y="9.2" width="6.4" height="1.2" rx="0.6" />
          </>
        )}
      </g>
      <path
        d={direction === 'out' ? 'M16.5 7h6.1M20.3 4.7 22.6 7l-2.3 2.3' : 'M22.6 7h-6.1M18.8 4.7 16.5 7l2.3 2.3'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-muted-foreground"
      />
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
