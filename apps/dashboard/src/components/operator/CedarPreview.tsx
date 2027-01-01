import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { diffCountOf } from '@/lib/boundary-draft';
import { cn } from '@/lib/cn';
import type { CedarLine } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { StandardChip } from './StandardChip';

/**
 * The compiled set, with the lines this draft changes marked.
 *
 * The node compiles the draft and returns the text; this screen marks the
 * difference between it and the set the node is running (`cedarDiffOf`). The
 * browser never produces Cedar and never computes a hash — that is the whole
 * reason the preview is honest: it is the same compiler that will sign,
 * answering the same input.
 *
 * ## Why the diff is not green and red
 *
 * Every other diff in the world is, and this one is not. `docs/visual-language.md`
 * spends green, amber and red on ADMITTED, DECLINED and BLOCKED and on nothing
 * else, because those three are the one piece of colour knowledge a viewer brings
 * with them — and this diff sits on a screen where a peer's outcome is drawn in
 * exactly those three. A green added line beside a green ADMITTED badge teaches a
 * reader that the colour means two things, which costs more than the diff gains.
 *
 * So the marks are structural and survive grayscale, a photocopy and the camera:
 * a `+` or `−` in a gutter of its own, a left rule, the added line at full weight
 * on a raised surface, the removed line struck through in the faint tone this
 * design already uses for something that is not there any more. Each one carries
 * its state as text for a reader who hears the screen rather than sees it.
 */
export function CedarPreview({ lines, className }: { lines: readonly CedarLine[]; className?: string }) {
  const counts = diffCountOf(lines);
  const review = operator.boundary.review;

  return (
    <section className={cn('flex min-h-0 flex-col rounded-xl border border-border bg-surface-1', className)}>
      {/* Wrapping, not truncating. The heading is the one line on this panel
          that says what the panel is, and squeezing it to fit a chip and a count
          on one row turned it into `THE RULE BOTH EN…`. A second row costs
          nothing on a pane this tall. */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>{review.cedar}</span>
          <StandardChip id="cedar" />
        </h2>
        <p className="text-xs tabular-nums text-muted-foreground">
          {counts.added === 0 && counts.removed === 0
            ? review.unchanged
            : fill(review.diffCount, { added: counts.added, removed: counts.removed })}
        </p>
        {/* The question the heading now raises, answered where it is asked: the
            peer runs its own rule over the same request and never sees this
            text (ADR-003 §4). It is a sentence and not an eyebrow, so it sits on
            a row of its own in sentence case rather than in the caps above. */}
        <p className="basis-full max-w-[72ch] text-xs leading-relaxed text-muted-foreground">{review.cedarNote}</p>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: the semantic form of role=group is a form grouping element, which is not what this is */}
      <div
        role="group"
        aria-label={review.cedar}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container reachable only by mouse fails axe scrollable-region-focusable
        tabIndex={0}
        className="scroll-pane scroll-shade [--shade-surface:var(--surface-1)] min-h-0 flex-1 overflow-y-auto py-3"
      >
        <ol className="font-mono text-xs leading-[1.6]">
          {lines.map((line, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a diff is a positional list — two identical lines (`};` twice) are two different lines of the file, and their position is the only thing that tells them apart
              key={`${index}-${line.text}`}
              className={cn(
                'flex gap-3 border-l-2 px-4',
                line.state === undefined && 'border-transparent',
                line.state === 'added' && 'border-foreground bg-surface-2 font-semibold text-foreground',
                line.state === 'removed' && 'border-border-strong text-faint-foreground line-through',
              )}
            >
              <span aria-hidden="true" className="w-2 shrink-0 select-none font-semibold">
                {line.state === 'added' ? '+' : line.state === 'removed' ? '−' : ''}
              </span>
              {line.state === undefined ? null : (
                <span className="sr-only">{line.state === 'added' ? review.added : review.removed}: </span>
              )}
              <code className="whitespace-pre-wrap wrap-anywhere">{line.text || ' '}</code>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * The meaning hash, before and after.
 *
 * Both halves are labelled, because "two hashes with an arrow between them" is
 * only obvious to somebody who already knows which way the arrow points. The
 * second one is the node's answer to the draft, not a value this screen worked
 * out, and the note under it says so.
 *
 * With no `next` there is nothing to show on the right: a set that did not pass
 * the schema check has no hash, because the node computes the hash *after* it
 * validates (ADR-010 §2.2). A placeholder there would be a number nobody will
 * ever see.
 */
export function HashChange({ now, next, className }: { now: string; next?: string; className?: string }) {
  const review = operator.boundary.review;
  return (
    <div className={cn('rounded-xl border border-border bg-surface-1 p-4', className)}>
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.hash}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{review.hashNow}</span>
          <Identifier value={now} kind="policyHash" size="sm" tone="muted" />
        </span>
        {/* Nothing after the arrow when there is nothing after the arrow. A
            draft that has moved nothing compiles to the set already running, and
            `b907e4c1 → b907e4c1` is a change notation over an absence of one. */}
        {next === undefined || next === now ? null : (
          <>
            <span aria-hidden="true" className="text-faint-foreground">
              &rarr;
            </span>
            <span className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{review.hashNext}</span>
              <Identifier value={next} kind="policyHash" size="sm" />
            </span>
          </>
        )}
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground">{review.note2}</p>
    </div>
  );
}

/**
 * What the validator said, where it refused.
 *
 * Rendered verbatim, in mono, because it is the engine's own message and a
 * paraphrase of it would be this screen's guess at a parser error. It is the
 * neutral error panel of `docs/visual-language.md` and not a red one: a
 * configuration fault must not look like a privacy decision (ADR-003).
 */
export function ValidationFailure({
  message,
  field,
  className,
}: {
  message?: string;
  /** Which part of the sentence the refusal is about, as the node named it. */
  field?: string;
  className?: string;
}) {
  const invalid = operator.boundary.invalid;
  return (
    <section
      role="alert"
      className={cn('rounded-xl border border-dashed border-border-strong bg-surface-2 p-5', className)}
    >
      <h3 className="text-base font-semibold">{invalid.title}</h3>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{invalid.note}</p>
      {/* The field a 422 names (ADR-010 appendix). On this surface a refusal is a
          typo far more often than it is a fault, and which part of the sentence it
          is about is the difference between a message somebody can act on and a
          parser error on a screen. */}
      {field === undefined ? null : (
        <p className="mt-3 flex flex-wrap items-baseline gap-2 text-sm">
          <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{invalid.field}</span>
          <code className="font-mono text-sm font-semibold">{field}</code>
        </p>
      )}
      {message === undefined ? null : (
        <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-surface-1 p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {message}
        </pre>
      )}
    </section>
  );
}
