import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { DataSource, Identity } from '@/lib/operator';
import { may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { StandardChip } from './StandardChip';

/**
 * Where the records come from.
 *
 * The one screen on which a person can make this product stop being a
 * demonstration, so it is the one screen where the synthetic badge is not a badge
 * in the corner but the subject of a panel. Switching to real records changes
 * nothing about what may leave — the boundary is the same rule, evaluated the
 * same way — and it changes everything about what a refusal is worth. The screen
 * says both halves of that in the same breath.
 *
 * The attribute classes are the source's, not the boundary's, and the page keeps
 * them apart: a class the boundary permits and the source does not expose cannot
 * be asked about, and an operator who does not know which of the two said no is
 * an operator filing the wrong bug.
 */
export function SourcesPage({
  identity,
  source,
  className,
}: {
  identity: Identity;
  /** The bound source, or nothing bound yet. */
  source?: DataSource;
  className?: string;
}) {
  const operates = may(identity.role, 'sources');

  return (
    <ConsoleMain className={className}>
      <PageHead title={operator.sources.title} lede={operator.sources.lede}>
        {source === undefined && operates ? <Action tone="signing">{operator.sources.bind}</Action> : null}
      </PageHead>

      {source === undefined ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{operator.sources.empty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{operator.sources.emptyNote}</p>
          <p className="mx-auto mt-2 max-w-[52ch] text-sm text-muted-foreground">{operator.sources.datasetNote}</p>
        </div>
      ) : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.sources.bound}>
          <dl className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,14rem)] gap-5 *:min-w-0">
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.sources.dataset}</dt>
              <dd className="mt-1.5 font-mono text-sm">{source.dataset}</dd>
            </div>
            <div>
              <dt className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
                {operator.sources.endpoint}
                <StandardChip id="mcp" />
              </dt>
              <dd className="mt-1.5 font-mono text-sm break-all">{source.endpoint}</dd>
            </div>
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.sources.probe}</dt>
              <dd className={cn('mt-1.5 text-sm font-semibold', source.probe.ok ? 'text-admitted' : 'text-blocked')}>
                {fill(source.probe.ok ? operator.sources.probeOk : operator.sources.probeFailed, {
                  when: source.probe.when,
                })}
              </dd>
            </div>
          </dl>

          <div className="mt-5 border-t border-border pt-5">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.sources.classes}</p>
            <ul className="mt-2.5 flex flex-wrap gap-2">
              {source.classes.map((attribute) => (
                <li
                  key={attribute}
                  className="rounded-full border border-border bg-surface-2 px-2.5 py-1 font-mono text-xs"
                >
                  {attribute}
                </li>
              ))}
            </ul>
            <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {operator.sources.classesNote}
            </p>
          </div>
        </section>
      )}

      <section
        className={cn(
          'rounded-xl border p-6',
          source?.synthetic === false
            ? 'border-blocked-border bg-blocked-surface'
            : 'border-synthetic-border bg-synthetic-surface',
        )}
        aria-label={operator.sources.syntheticTitle}
      >
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 className={cn('text-xl leading-tight font-semibold', source?.synthetic !== false && 'text-synthetic')}>
              {source?.synthetic === false ? operator.sources.real : operator.sources.synthetic}
            </h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {source?.synthetic === false ? operator.sources.realNote : operator.sources.switchNote}
            </p>
          </div>
          {/* Which classes the dataset declares and whether its records are real
              are attributes of the `Cohort::Dataset` entity in the signed set
              (ADR-010 §5.3), so changing either is a boundary change and an
              officer's. This panel therefore has no switch for anybody — it says
              where the switch is instead (SUP-1344's rule, applied to a control
              that would have been on the wrong screen). */}
          <span className="shrink-0 rounded-full border border-border bg-surface-1 px-2.5 py-1 text-xs font-semibold text-muted-foreground">
            {operator.sources.switchToReal}
          </span>
        </div>
      </section>

      {operates ? null : <ElsewhereNote title={operator.sources.bind} note={operator.sources.bindNoteViewer} />}
    </ConsoleMain>
  );
}
