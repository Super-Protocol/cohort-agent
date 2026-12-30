import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { markOf } from '@/lib/room';

export interface PartyChip {
  name: string;
  /** Live means: this organization is doing something right now. */
  live?: boolean;
}

/**
 * Who is in this session, how long it has been running, and the two things a
 * person can do with it.
 *
 * Identifiers are deliberately absent: the pinned digests that used to be the
 * largest thing on this bar live in the receipts view and in each perimeter's
 * details, because a digest is what you check afterwards, not what you watch.
 */
export function SessionTopBar({
  title,
  subtitle,
  parties,
  elapsed,
  running,
  onReceipts,
  onVerify,
  className,
}: {
  title: string;
  subtitle: string;
  parties: readonly PartyChip[];
  elapsed: string;
  running: boolean;
  /**
   * The other of the two things a person can do with a session: read its
   * receipts. Rendered only where there is somewhere to go — the stories show
   * the bar, the live room carries the link.
   */
  onReceipts?: () => void;
  onVerify?: () => void;
  className?: string;
}) {
  return (
    <header
      className={cn(
        '@max-stage/room:h-15 @max-stage/room:gap-5 @max-stage/room:px-5 flex h-18 shrink-0 items-center gap-6 border-b border-border bg-surface-1 px-7',
        className,
      )}
    >
      <span className="flex items-center gap-2.5 border-r border-border pr-5.5">
        <Mark />
        <span className="text-base font-semibold">{product.app.name}</span>
      </span>

      <span className="min-w-0">
        <span className="block truncate text-base font-semibold">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
      </span>

      <ul className="flex shrink-0 items-center gap-1.5">
        {parties.map((party) => (
          <li
            key={party.name}
            title={party.name}
            className={cn(
              'flex size-7 items-center justify-center rounded-[0.5625rem] border text-xs font-semibold',
              party.live
                ? 'border-primary-border bg-primary-surface text-primary'
                : 'border-border bg-surface-3 text-muted-foreground',
            )}
          >
            {markOf(party.name)}
            <span className="sr-only">{party.name}</span>
          </li>
        ))}
      </ul>

      <div className="ml-auto flex shrink-0 items-center gap-3">
        <span className="flex h-7 items-center gap-1.5 rounded-full border border-synthetic-border bg-synthetic-surface px-2.5 text-xs font-medium text-synthetic">
          {product.app.syntheticBadge}
        </span>
        <span
          className={cn(
            'flex h-7 items-center gap-2 rounded-full border px-2.5 text-xs font-medium tabular-nums',
            running
              ? 'border-primary-border bg-primary-surface text-primary'
              : 'border-border bg-surface-2 text-muted-foreground',
          )}
        >
          {running ? <span className="size-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
          {elapsed} {running ? product.room.running : product.room.finished}
        </span>
        {onReceipts ? (
          <button
            type="button"
            onClick={onReceipts}
            className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
          >
            {product.room.receiptsAction}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onVerify}
          className="flex h-9 items-center rounded-[0.5625rem] border border-primary bg-primary px-3.5 text-sm font-semibold text-primary-foreground"
        >
          {product.room.verifyAction}
        </button>
      </div>
    </header>
  );
}

function Mark() {
  return (
    <span
      className="relative flex size-6.5 shrink-0 items-center justify-center rounded-lg bg-primary"
      aria-hidden="true"
    >
      <span className="size-2.5 rounded-xs border-2 border-primary-foreground" />
    </span>
  );
}
