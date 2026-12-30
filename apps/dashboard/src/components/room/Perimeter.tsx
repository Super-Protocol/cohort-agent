import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * One organization's enclave, drawn as a room rather than a card.
 *
 * The wall is the whole point of the component: it is a structural line of
 * `--wall-width`, not a 1px card border, because the reading SUP-1309 had to
 * remove was "cards floating in space". The tab sits *on* the wall so that the
 * wall is read as an edge with a label, and the floor is a surface of its own so
 * that the inside of a perimeter is visibly a different place from the plane the
 * perimeters stand on.
 *
 * Tone is a claim, never decoration: `live` means this perimeter has an open,
 * verified channel to another one, and it is the only state that glows.
 *
 * ## The palisade and the plinth (SUP-1334)
 *
 * The Videographer's kit draws the same shape the explainer does: a wall you can
 * **see through** — evenly spaced verticals, fading towards the middle of the
 * room — standing on a plinth, which is the confidential hardware. There is no
 * second box inside it: the perimeter *is* the hardware (SUP-1310 v1.2).
 *
 * This is also what makes a sparsely filled perimeter read as a room with space
 * in it rather than as a half-empty card, which is the reading the opening
 * frames had at 1920 × 1080.
 */
const perimeter = cva(
  /* `perimeter-palisade` paints the floor and its verticals in one background,
     so the gradient utilities that used to do it are gone from here. */
  'perimeter-palisade perimeter-plinth relative flex min-h-0 min-w-0 flex-col rounded-2xl wall shadow-lg transition-colors',
  {
    variants: {
      tone: {
        neutral: 'border-wall',
        /* A live perimeter's palisade takes the channel's own colour, which is
           the kit's rule: the wall lights where the channel reaches it. */
        live: 'border-wall-live shadow-[0_0_0_6px_var(--halo)] [--palisade:var(--palisade-live)]',
        declined: 'border-wall-declined',
        blocked: 'border-wall-blocked',
      },
      state: {
        normal: '',
        /**
         * Present, but not where the attention is.
         *
         * Not opacity: a translucent perimeter takes every token inside it below
         * 4.5:1 and the design check fails it, correctly — a quiet perimeter is
         * still a perimeter somebody has to be able to read. It recedes by
         * dropping its shadow and standing on the plane's own surface instead.
         *
         * It keeps its palisade: a quiet room is still a room, and taking the
         * wall away would say the organization had left the session.
         */
        quiet: 'shadow-none [--floor:var(--surface-2)] [--floor-2:var(--surface-2)]',
      },
    },
    defaultVariants: { tone: 'neutral', state: 'normal' },
  },
);

const tab = cva(
  'absolute -top-2.5 left-6 flex h-5 items-center gap-1.5 rounded-full border bg-canvas px-2.5 text-eyebrow font-semibold uppercase',
  {
    variants: {
      tone: {
        neutral: 'border-wall text-muted-foreground',
        live: 'border-wall-live text-primary',
        declined: 'border-wall-declined text-declined',
        blocked: 'border-wall-blocked text-blocked',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export interface PerimeterProps extends VariantProps<typeof perimeter> {
  /** The word on the wall: `Perimeter`, `Perimeter · live`, `Laboratory`. */
  label: string;
  children: React.ReactNode;
  className?: string;
}

export function Perimeter({ label, tone, state, className, children }: PerimeterProps) {
  return (
    <section className={cn(perimeter({ tone, state }), className)}>
      <span className={tab({ tone })}>
        <LockGlyph />
        {label}
      </span>
      {children}
    </section>
  );
}

/** The head of a perimeter: who it is, and one badge's worth of what it is doing. */
export function PerimeterHead({
  mark,
  name,
  subtitle,
  children,
}: {
  /** Two letters. A monogram, never a logo: these are roles, not brands. */
  mark: string;
  name: string;
  /** What this organization is in this session: sponsor, holder, laboratory. */
  subtitle: string;
  children?: React.ReactNode;
}) {
  /* The badge wraps under the name rather than squeezing it: in the answer act
     at 1440 the laboratory column is 253px wide, and a row that kept the
     monogram, the name and an `ADMITTED` badge side by side truncated the name
     to `L…` — the admitted laboratory was the only nameless organization on the
     frame (SUP-1337). `basis-32` is the width the name claims before anything
     else gets a share; above it the row is the single line it has always been. */
  return (
    <header className="@max-stage/room:px-4 @max-stage/room:pt-4 @max-stage/room:pb-2.5 flex flex-wrap items-start gap-x-3 gap-y-2 px-5 pt-5 pb-3.5">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-3 text-[0.9375rem] font-semibold">
        {mark}
      </span>
      <div className="min-w-0 flex-1 basis-32">
        <h2 className="truncate text-xl leading-tight font-semibold tracking-tight">{name}</h2>
        <p className="truncate text-sm text-muted-foreground">{subtitle}</p>
      </div>
      {children}
    </header>
  );
}

/**
 * Everything that is inside this organization's wall.
 *
 * It scrolls rather than clips: a perimeter whose contents outgrow the frame is
 * a real state in a product (a session with more peers, a longer conclusion),
 * and silently cutting a count in half would be worse than a scrollbar. The
 * composed screens are tuned so that no filmed frame reaches it, and the design
 * check asserts that.
 */
export function PerimeterBody({ label, className, ...rest }: React.HTMLAttributes<HTMLDivElement> & { label: string }) {
  /* A scroll container that only answers to a mouse is unreachable by keyboard
     (axe `scrollable-region-focusable`, which the design check runs as an error),
     so it is focusable and named. `group` rather than `region`: three perimeters
     on one screen would be three landmarks competing for the same name, and a
     landmark is not what the inside of a wall is. */
  return (
    // biome-ignore lint/a11y/useSemanticElements: the semantic form of role=group is a form grouping element, which is not what this is
    <div
      role="group"
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container reachable only by mouse fails axe scrollable-region-focusable
      tabIndex={0}
      className={cn(
        'scroll-pane @max-stage/room:gap-1.5 @max-stage/room:px-4 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5',
        className,
      )}
      {...rest}
    />
  );
}

/**
 * The organization's own rule, on the inside of its own wall.
 *
 * It sits at the bottom of every perimeter in every act, because the claim the
 * product makes is that the rule is what the wall is made of.
 */
export function PerimeterBoundary({ label, hint, rule }: { label: string; hint: string; rule: string }) {
  return (
    <footer className="@max-stage/room:px-4 @max-stage/room:pt-3 @max-stage/room:pb-3 mt-auto flex items-start gap-2.5 border-t border-dashed border-border px-5 pt-3.5 pb-4">
      <ShieldGlyph />
      <div className="min-w-0 flex-1">
        <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</p>
        <p className="mt-1 text-sm text-muted-foreground">{rule}</p>
        <p className="sr-only">{hint}</p>
      </div>
    </footer>
  );
}

function LockGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <path
        d="M5 7.5V5.6a3 3 0 0 1 6 0v1.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="3" y="7.5" width="10" height="6.2" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

function ShieldGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="mt-0.5 shrink-0 text-muted-foreground"
    >
      <path
        d="M8 2.1 13 4v4.3c0 3-2.1 5.1-5 5.8-2.9-.7-5-2.8-5-5.8V4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M5.9 8.1 7.3 9.5l2.9-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
