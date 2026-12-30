import { cn } from '@/lib/cn';

/**
 * One kind of thing that stays inside a perimeter, with how many of it there are.
 *
 * The lock is not decoration and not a claim about encryption: it marks the row
 * as something the boundary does not let out, which is the one fact the tile
 * exists to carry. The count is the node's own count of its own records.
 *
 * How much of a plinth it is drawn on is `quiet`: see the prop.
 */
export function SealedTile({
  label,
  count,
  note,
  quiet = false,
  className,
}: {
  label: string;
  /** Rendered as given: the board never re-rounds a number a node produced. */
  count: string;
  note?: string;
  /**
   * What stays inside is no longer what the frame is about.
   *
   * The tile is a plinth while the agent is reading its own records — the act
   * whose subject these counts are — and a line afterwards: the lock, the label
   * and the count, on the perimeter's own floor instead of on a surface of
   * their own. Nothing is dropped, which is the point; the same fold the sealed
   * exchange makes when its run is over (`settled`, SUP-1337) and the same word
   * `Perimeter` uses for a room that is still a room but not where the
   * attention is. At 1920 the three plinths were the 60px the clinic's own
   * inside was cut by in the laboratories act and the 40px in the exchange act
   * (SUP-1354).
   */
  quiet?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        '@max-stage/room:gap-2 @max-stage/room:px-2.5 @max-stage/room:py-1.5 flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-sealed-surface px-3 py-2.5',
        quiet && '@max-stage/room:px-0 @max-stage/room:py-0 gap-2 border-transparent bg-transparent px-0 py-0',
        className,
      )}
    >
      <span
        className={cn(
          '@max-stage/room:size-5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-1 text-sealed',
          quiet && 'size-5',
        )}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M5 7.5V5.6a3 3 0 0 1 6 0v1.9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <rect x="3" y="7.5" width="10" height="6.2" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </span>
      {/* Wrapped, never truncated: at 1440 this read `Model calls inside the…`,
          and what stays inside a perimeter is the claim the tile is making
          (SUP-1337). A taller tile is the lesser evil, and the comment on the
          column beside it has said so since SUP-1309. */}
      <span className="min-w-0 flex-1 text-sm leading-snug">
        {label}
        {note ? <span className="text-faint-foreground"> · {note}</span> : null}
      </span>
      <span className="shrink-0 text-sm font-semibold tabular-nums">{count}</span>
    </div>
  );
}
