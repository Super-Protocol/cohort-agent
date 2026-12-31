import { SyntheticDataBadge } from '@/components/primitives/SyntheticDataBadge';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Dataset, type Identity, may } from '@/lib/operator';
import { Action, ActionLink, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { SessionBanner } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * Where the records come from, and the one thing on this screen that is a choice.
 *
 * The records server is a container of this deployment's own Pod: its address is
 * in the measured spec and it is **not a setting** (ADR-010 §5.3). What an
 * operator binds is the *dataset* — one of the ones the server lists over MCP —
 * and that is the whole of what this page writes.
 *
 * ## Two facts the dataset carries, and only one of them is editable here
 *
 * Its **attribute classes** and its **synthetic flag** are attributes of the
 * `Cohort::Dataset` entity in the signed set, so they are a boundary change and
 * an officer's. They are read-only here with a link to the editor, and the reason
 * is on the screen: a dataset whose entity the set does not declare cannot be
 * bound at all, for the same reason a proposal cannot name a class the entity set
 * lacks.
 *
 * The synthetic flag is the one with a consequence a person can see. Every screen
 * of a session over synthetic records carries the marker; a dataset the source
 * reports as real carries none, and the first session after that is a session
 * about people. The screen says that in those words, beside the flag, rather
 * than leaving a reader to discover it when the badge stops appearing.
 */
export type SourcesStage = 'list' | 'binding' | 'unreachable' | 'empty';

export function SourcesPage({
  identity,
  server,
  datasets,
  stage = 'list',
  boundaryHref,
}: {
  identity: Identity;
  /** The records server's own address, as the Pod spec carries it. */
  server: string;
  /** What `records.listDatasets` answered. */
  datasets: readonly Dataset[];
  stage?: SourcesStage;
  boundaryHref?: string;
}) {
  const operatorMay = may(identity.role, 'data.source');
  const copy = operator.sources;
  const bound = datasets.find((dataset) => dataset.bound === true);

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede} />

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.server}>
        <h2 className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>{copy.server}</span>
          {/* How the agent asks it, which is the one thing about this card that
              is a protocol rather than an address. */}
          <StandardChip id="mcp" />
        </h2>
        <p className="mt-2 font-mono text-sm break-all">{server}</p>
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.serverNote}</p>
      </section>

      {operatorMay ? null : <RoleNote note={copy.bindNote} role={identity.role} />}

      {stage === 'unreachable' ? (
        <section role="alert" className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
          <h2 className="text-base font-semibold">{copy.unreachable}</h2>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.unreachableNote}</p>
        </section>
      ) : null}

      {stage === 'empty' || (datasets.length === 0 && stage !== 'unreachable') ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{copy.empty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.emptyNote}</p>
        </div>
      ) : null}

      {datasets.length === 0 ? null : (
        <section aria-label={copy.datasets} className="grid gap-3">
          <div>
            <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.datasets}</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">{copy.datasetsNote}</p>
          </div>
          <ul className="grid gap-3">
            {datasets.map((dataset) => (
              <li key={dataset.datasetId}>
                <DatasetCard
                  dataset={dataset}
                  operatorMay={operatorMay}
                  binding={stage === 'binding' && dataset.bound !== true}
                  boundaryHref={boundaryHref}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {bound === undefined ? null : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.syntheticTitle}>
          <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.syntheticTitle}</h2>
          <div className="mt-2.5 flex flex-wrap items-center gap-3">
            <span className="text-base font-semibold">{bound.synthetic ? copy.synthetic : copy.real}</span>
            {bound.synthetic ? <SyntheticDataBadge /> : null}
          </div>
          <p className="mt-2.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.syntheticNote}</p>
          {bound.synthetic ? null : (
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.realWarning}</p>
          )}
        </section>
      )}
    </ConsoleMain>
  );
}

function DatasetCard({
  dataset,
  operatorMay,
  binding,
  boundaryHref,
}: {
  dataset: Dataset;
  operatorMay: boolean;
  binding: boolean;
  boundaryHref?: string;
}) {
  const copy = operator.sources;
  return (
    <article
      className={cn(
        'rounded-xl border bg-surface-1 p-5',
        dataset.bound === true ? 'border-primary-border' : 'border-border',
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-mono text-base font-semibold break-all">{dataset.datasetId}</h3>
        {dataset.bound === true ? (
          <span className="inline-flex h-6 items-center rounded-full border border-primary-border bg-primary-surface px-2 text-xs font-semibold text-primary">
            {copy.bound}
          </span>
        ) : null}
        {dataset.declaredInBoundary ? null : (
          <span className="inline-flex h-6 items-center rounded-full border border-dashed border-border-strong bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
            {copy.undeclared}
          </span>
        )}
      </div>

      {dataset.declaredInBoundary ? null : (
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.undeclaredNote}</p>
      )}

      <div className="mt-4 grid gap-1.5">
        <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.classes}</p>
        <ul className="flex flex-wrap gap-2">
          {dataset.attributeClasses.map((attribute) => (
            <li
              key={attribute}
              className="inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 font-mono text-xs"
            >
              {attribute}
            </li>
          ))}
        </ul>
        <p className="max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.classesNote}</p>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {operatorMay && dataset.bound !== true && dataset.declaredInBoundary ? (
          <Action tone="signing" disabled={binding} aria-busy={binding || undefined}>
            {binding ? copy.binding : copy.bind}
          </Action>
        ) : null}
        {boundaryHref === undefined ? null : (
          <ActionLink href={boundaryHref} tone="quiet">
            {copy.openBoundary}
          </ActionLink>
        )}
      </div>
    </article>
  );
}
