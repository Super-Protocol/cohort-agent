import { Identifier } from '@/components/primitives/Identifier';
import { Eyebrow, Panel, PanelTitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import { formatCohortSize } from '@/lib/identifiers';
import type { CohortResultState } from '@/lib/session';

/**
 * The one typed answer that reaches the requester. The cohort size is the largest
 * thing on the screen because it is the point of the session — and it is a range,
 * which is the second point.
 *
 * The number is rendered with `tabular-nums` and allowed to shrink one step rather
 * than wrap: a five-digit range at 390px must not push the threshold line out of
 * the card.
 */
export function CohortResultCard({ result, className }: { result?: CohortResultState; className?: string }) {
  if (!result) {
    return (
      <Panel className={cn('flex flex-col gap-2', className)}>
        <Eyebrow>{copy.result.title}</Eyebrow>
        <p className="text-sm text-muted-foreground">{copy.result.pending}</p>
      </Panel>
    );
  }

  const suppressed = result.cohortSize.kind === 'suppressed';

  return (
    <Panel className={cn('@container flex min-w-0 flex-col gap-5', className)} aria-labelledby="result-title">
      <div className="flex flex-col gap-1">
        <Eyebrow>{copy.result.title}</Eyebrow>
        <PanelTitle id="result-title" className="sr-only">
          {copy.result.title}
        </PanelTitle>
      </div>

      {/* Three blocks side by side once the card is wide: the answer, why it is
          shaped the way it is, and what it can be checked against. Stacked they
          push the provenance past the bottom of a 1080 frame. */}
      <div className="grid min-w-0 gap-5 @3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] @3xl:gap-8">
        <div className="flex min-w-0 flex-col gap-1">
          <Eyebrow>{copy.result.cohortSizeLabel}</Eyebrow>
          <p
            className={cn(
              'min-w-0 font-mono leading-none tabular-nums break-words',
              suppressed ? 'text-xl text-declined' : 'text-4xl text-foreground @md:text-5xl',
            )}
          >
            {formatCohortSize(result.cohortSize)}
          </p>
          {result.cohortSize.kind === 'range' ? (
            <p className="font-mono text-xs text-muted-foreground">
              {`${copy.result.roundingLabel} ${result.cohortSize.width}`}
            </p>
          ) : (
            <p className="font-mono text-xs text-muted-foreground">
              {`${copy.result.thresholdLabel} ${result.cohortSize.k}`}
            </p>
          )}
        </div>

        {result.dropoutFactor ? (
          <div className="flex min-w-0 flex-col gap-1 border-t border-border pt-4 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-8">
            <Eyebrow>{copy.result.dropoutLabel}</Eyebrow>
            <p className="font-mono text-sm break-all text-foreground">{result.dropoutFactor.criterionId}</p>
            <p className="font-mono text-sm tabular-nums text-muted-foreground">
              {`${result.dropoutFactor.share.low}\u2013${result.dropoutFactor.share.high}%`}
            </p>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-4 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-8">
          <Eyebrow>{copy.result.provenanceLabel}</Eyebrow>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <Identifier
              value={result.provenance.policyHash}
              kind="policyHash"
              tone="muted"
              size="sm"
              className="px-0"
            />
            {result.provenance.psiResultHash ? (
              <Identifier
                value={result.provenance.psiResultHash}
                kind="psiResultHash"
                tone="muted"
                size="sm"
                className="px-0"
              />
            ) : null}
            <span className="font-mono text-xs text-faint-foreground">
              {`${result.provenance.receiptSpanIds.length} spans`}
            </span>
          </div>
        </div>
      </div>
    </Panel>
  );
}
