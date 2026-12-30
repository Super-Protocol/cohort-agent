import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { VerifyCheck } from '@/lib/room';

/**
 * The ten steps `verify` runs, in its own order, in a person's words.
 *
 * `id` is the CLI's step id and is shown so a reader can line a row up with the
 * raw transcript. A check that could not be decided is `unproven` and is marked
 * as such rather than being quietly counted as a pass.
 */
export function CheckList({ checks, className }: { checks: readonly VerifyCheck[]; className?: string }) {
  return (
    <section className={cn('@max-stage/screen:gap-2.5 grid min-h-0 gap-3', className)}>
      <div>
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.receipts.checksTitle}</h2>
        <p className="mt-1 text-xs text-faint-foreground">{product.receipts.checksHint}</p>
      </div>
      <ul className="@max-stage/screen:gap-0 grid gap-0.5">
        {checks.map((check) => (
          <li
            key={check.id}
            className="@max-stage/screen:py-2 flex items-center gap-3 rounded-[0.5625rem] px-3 py-2.5 odd:bg-surface-2"
          >
            <Mark state={check.state} />
            <span className="min-w-0 flex-1 text-sm">{check.text}</span>
            <span className="shrink-0 rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-faint-foreground">
              {check.id}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Mark({ state }: { state: VerifyCheck['state'] }) {
  const common = 'flex size-4.5 shrink-0 items-center justify-center rounded-full border text-xs font-bold';
  if (state === 'pass') {
    return (
      <span className={cn(common, 'border-admitted-border bg-admitted-surface text-admitted')}>
        <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3.2 8.4 6.3 11.5 12.8 4.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="sr-only">{product.checks.state.pass}</span>
      </span>
    );
  }
  if (state === 'fail') {
    return (
      <span className={cn(common, 'border-blocked-border bg-blocked-surface text-blocked')}>
        <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M4.5 4.5l7 7M11.5 4.5l-7 7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
        <span className="sr-only">{product.checks.state.fail}</span>
      </span>
    );
  }
  if (state === 'unproven') {
    return (
      <span className={cn(common, 'border-declined-border bg-declined-surface text-declined')}>
        <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 8h8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
        <span className="sr-only">{product.checks.state.skipped}</span>
      </span>
    );
  }
  return (
    <span className={cn(common, 'border-border bg-surface-3 text-muted-foreground')}>
      <span className="sr-only">{product.checks.state.pending}</span>
    </span>
  );
}
