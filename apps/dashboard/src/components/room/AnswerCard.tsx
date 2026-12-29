import { Identifier } from '@/components/primitives/Identifier';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { CohortResultState } from '@/lib/session';

/**
 * The answer, as it reached the sponsor.
 *
 * Every number here is read off the `CohortResult` the egress gateway produced.
 * The card does not round, band or derive anything: the count was bounded once,
 * by the gateway, and a screen that bounded it a second time could disagree with
 * the receipt (SUP-1284). Suppression is a first-class state, not an error —
 * "fewer than the agreed minimum" is a legitimate answer to a feasibility
 * question and is rendered as one.
 */
export function AnswerCard({ result, className }: { result?: CohortResultState; className?: string }) {
  if (!result) return <EmptyAnswer className={className} />;

  const suppressed = result.cohortSize.kind === 'suppressed';
  return (
    <section
      className={cn(
        'animate-answer-land rounded-xl border p-5',
        suppressed ? 'border-border bg-surface-2' : 'border-admitted-border bg-admitted-surface',
        className,
      )}
    >
      <h3
        className={cn('text-eyebrow font-semibold uppercase', suppressed ? 'text-muted-foreground' : 'text-admitted')}
      >
        {suppressed ? product.answer.suppressedTitle : product.answer.title}
      </h3>
      {result.cohortSize.kind === 'range' ? (
        <p className="mt-1.5 text-5xl leading-none font-semibold tracking-tight tabular-nums">
          {result.cohortSize.low} – {result.cohortSize.high}
        </p>
      ) : (
        <p className="mt-1.5 text-3xl leading-tight font-semibold tabular-nums">&lt; {result.cohortSize.k}</p>
      )}
      <p className="mt-2.5 text-base text-muted-foreground">
        {suppressed ? product.answer.suppressedNote : product.answer.bandNote}
      </p>
      <dl className="mt-4 grid gap-1.5 border-t border-admitted-border pt-3.5 text-xs">
        <div className="flex items-center gap-2">
          <dt className="text-faint-foreground">{product.answer.provenance}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Identifier value={result.provenance.policyHash} kind="policyHash" size="sm" tone="muted" />
            {result.provenance.psiResultHash ? (
              <Identifier value={result.provenance.psiResultHash} kind="psiResultHash" size="sm" tone="muted" />
            ) : null}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Before an answer exists. The sponsor's perimeter is never blank. */
function EmptyAnswer({ className }: { className?: string }) {
  return (
    <section className={cn('rounded-xl border border-dashed border-border-strong bg-surface-2 p-5', className)}>
      <h3 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.answer.notYet}</h3>
      <p className="mt-2 text-sm text-muted-foreground">{product.answer.notYetNote}</p>
    </section>
  );
}
