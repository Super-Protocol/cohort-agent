import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { CedarLine } from '@/lib/operator';

/**
 * The compiled set, with the lines this draft changes marked.
 *
 * The node compiles the draft and returns this; the browser never produces Cedar
 * and never computes a hash. That is the whole reason the preview is honest — it
 * is the same compiler that will sign, answering the same input.
 *
 * A changed line is marked **twice**: by a glyph in the gutter and by a tint. The
 * tint is the faster read and the glyph is the one a person who cannot tell the
 * two tints apart still gets, which is the same rule the outcome badges follow.
 */
export function CedarPreview({ lines, className }: { lines: readonly CedarLine[]; className?: string }) {
  return (
    <section className={cn('flex min-h-0 flex-col rounded-xl border border-border bg-surface-1', className)}>
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.boundary.review.cedar}</h2>
        <p className="flex items-center gap-3 text-xs">
          <span className="flex items-center gap-1.5 text-admitted">
            <span aria-hidden="true" className="font-mono font-semibold">
              +
            </span>
            {operator.boundary.review.added}
          </span>
          <span className="flex items-center gap-1.5 text-blocked">
            <span aria-hidden="true" className="font-mono font-semibold">
              &minus;
            </span>
            {operator.boundary.review.removed}
          </span>
        </p>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: the semantic form of role=group is a form grouping element, which is not what this is */}
      <div
        role="group"
        aria-label={operator.boundary.review.cedar}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container reachable only by mouse fails axe scrollable-region-focusable
        tabIndex={0}
        className="scroll-pane scroll-shade [--shade-surface:var(--surface-1)] min-h-0 flex-1 overflow-y-auto py-3"
      >
        <ol className="font-mono text-xs leading-[1.6]">
          {keyed(lines).map(([key, line]) => (
            <li
              key={key}
              className={cn(
                'flex gap-3 px-4',
                line.state === 'added' && 'bg-admitted-surface text-admitted',
                line.state === 'removed' && 'bg-blocked-surface text-blocked',
              )}
            >
              <span aria-hidden="true" className="w-2 shrink-0 select-none font-semibold">
                {line.state === 'added' ? '+' : line.state === 'removed' ? '−' : ''}
              </span>
              {line.state === undefined ? null : (
                <span className="sr-only">
                  {line.state === 'added' ? operator.boundary.review.added : operator.boundary.review.removed}:{' '}
                </span>
              )}
              <code className="min-w-0 flex-1 whitespace-pre-wrap break-words">{line.text || ' '}</code>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * A stable key per line, since two identical lines of Cedar are ordinary — two
 * `) when {` in one file, and a dozen blank ones — and an index is not a key:
 * the preview is replaced whole on every change.
 */
function keyed(lines: readonly CedarLine[]): [string, CedarLine][] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = `${line.state ?? 'kept'}:${line.text}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return [`${base}#${count}`, line];
  });
}

/**
 * The meaning hash, before and after.
 *
 * Both halves are labelled, because "two hashes with an arrow between them" is
 * only obvious to somebody who already knows which way the arrow points. The
 * second one is the node's answer to the draft, not a value this screen worked
 * out, and the note under it says so.
 */
export function HashChange({ now, next, className }: { now: string; next: string; className?: string }) {
  return (
    <div className={cn('rounded-xl border border-border bg-surface-1 p-4', className)}>
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.boundary.review.hash}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{operator.boundary.review.hashNow}</span>
          <Identifier value={now} kind="policyHash" size="sm" tone="muted" />
        </span>
        <span aria-hidden="true" className="text-faint-foreground">
          &rarr;
        </span>
        <span className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{operator.boundary.review.hashNext}</span>
          <Identifier value={next} kind="policyHash" size="sm" />
        </span>
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground">{operator.boundary.review.hashNote}</p>
    </div>
  );
}
