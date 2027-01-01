import { SyntheticDataBadge } from '@/components/primitives/SyntheticDataBadge';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Dataset, type EditableBy, type Identity, mayChange } from '@/lib/operator';
import { Action, ActionLink, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { ReadOnlyDeployment, type SectionState, SettingsControl, sectionProps } from './SettingsControl';
import { SessionBanner } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * Where the records come from, and the one thing on this screen that is a choice.
 *
 * The records server is a container of this deployment's own Pod: its address is
 * in the measured spec and it is **not a setting** (ADR-010 §5.3). What an
 * operator binds is the *dataset* — one of the ones that server lists over MCP —
 * and that is the whole of what this page writes.
 *
 * ## `declaredInBoundary` is the reason a row cannot be bound, and the only one
 *
 * The node serves the join onto the signed entity set per row rather than as a
 * filter, and the screen draws it the same way: an operator who cannot find the
 * dataset they were told to bind is owed *this one exists and your boundary does
 * not declare it, ask your officer* and not an empty list. The attribute classes
 * and the synthetic flag are attributes of that `Cohort::Dataset` entity, so they
 * are a boundary change and an officer's — read-only here, with a link to the
 * editor and the reason on the screen.
 *
 * The refusal it leads to is the same answer, said by the enforcement point: the
 * node's 422 names `datasetId`, and {@link SettingsControl} renders it as *your
 * officer has not declared this* with the node's own sentence under it, rather
 * than as something having gone wrong.
 *
 * And it is the **only** rule this screen applies, because the apply applies no
 * other (SUP-1425). A screen stricter than its enforcement point is a screen with
 * states it cannot leave: withholding the bind from a declared dataset no reader
 * of this deployment holds took Laboratory A to `clinic-records` with no way back
 * to the binding it shipped with, while the node accepted that very apply from a
 * hand-written request. A row whose dataset nothing here holds now states the
 * consequence — an entity to evaluate against and nothing to count — and offers
 * the bind anyway.
 *
 * ## Notes and identifiers are two readers, and a row says which one it has
 *
 * MCP serves notes. A laboratory's dataset is a pseudonymous identifier set read
 * by the PSI party inside the perimeter, which MCP does not list and should not
 * (SUP-1246) — so `identifierCount` is what that row carries, and what it reads
 * as is the reader it has and not the absence of the other one. Only a dataset
 * neither reader holds is *Declared, not served*.
 *
 * ## The synthetic flag says its consequence in words
 *
 * It is the one fact on this screen with a consequence a person can see. Every
 * screen of a session over synthetic records carries the marker; a dataset the
 * source reports as real carries none, and the first session after that is a
 * session about people. The screen says that in those words, beside the flag,
 * rather than leaving a reader to discover it when the badge stops appearing.
 */
export function SourcesPage({
  identity,
  editableBy,
  editable = true,
  bound,
  datasets,
  available = true,
  listed = true,
  selected,
  state,
  server,
  boundaryHref,
  signInHref,
  onSelect,
  onReason,
  onApply,
  onDiscard,
  onReload,
}: {
  identity: Identity;
  /** `editableBy` off `GET /internal/console/settings`. The node's own answer. */
  editableBy: EditableBy;
  editable?: boolean;
  /** The dataset bound right now, from the settings in force. */
  bound: string | null;
  /** What `GET /internal/console/data-sources` listed. */
  datasets: readonly Dataset[];
  /** `available` off the same document: `false` is a Pod with no records server. */
  available?: boolean;
  /**
   * Whether the list was read at all.
   *
   * `false` for a viewer, whose role that read is above (ADR-010 appendix), and
   * for a node that did not answer. Which of the two it is, the screen says from
   * the role it already knows.
   */
  listed?: boolean;
  /** The dataset this person has chosen to bind. `undefined` means: no draft. */
  selected?: string | null;
  state?: SectionState;
  /** What this Pod's records server says it is, off `GET …/facts` (`mcp`). */
  server?: { name: string; version?: string; tools: readonly string[] };
  boundaryHref?: string;
  signInHref?: string;
  onSelect?: (datasetId: string | null) => void;
  onReason?: (text: string) => void;
  onApply?: () => void;
  onDiscard?: () => void;
  onReload?: () => void;
}) {
  const copy = operator.sources;
  const operatorMay = editable && mayChange(identity.role, 'data.source', editableBy);
  /* Whether this role reads the list at all, which is a different question from
     whether it may bind: `GET /internal/console/data-sources` is an operator's
     read on a deployment that applies nothing too, so `editable` is not in it. */
  const mayRead = mayChange(identity.role, 'data.source', editableBy);
  const boundDataset = datasets.find((dataset) => dataset.datasetId === bound);

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      <PageHead title={copy.title} lede={copy.lede} />

      {editable ? null : <ReadOnlyDeployment />}

      {server === undefined ? null : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.server}>
          <h2 className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
            <span>{copy.server}</span>
            {/* How the agent asks it, which is the one thing about this card that
                is a protocol rather than a container. */}
            <StandardChip id="mcp" />
          </h2>
          <p className="mt-2 font-mono text-sm break-all">
            {server.name}
            {server.version === undefined ? '' : ` ${server.version}`}
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {server.tools.map((tool) => (
              <li
                key={tool}
                className="inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 font-mono text-xs"
              >
                {tool}
              </li>
            ))}
          </ul>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.serverNote}</p>
        </section>
      )}

      {/* What is bound, which is the one fact on this screen every role reads —
          it is on the settings document, not behind the operator's list. */}
      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.boundTitle}>
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.boundTitle}</h2>
        {bound === null ? (
          <>
            <p className="mt-2 text-base font-semibold">{copy.boundNone}</p>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.emptyNote}</p>
          </>
        ) : (
          <p className="mt-2 font-mono text-base font-semibold break-all">{bound}</p>
        )}
      </section>

      {/* The list did not come back, and that is **two** different facts the node
          tells apart: a role below the section, for whom this read is an
          operator's (ADR-010 appendix), and a read that did not answer. The
          sentence is chosen from the served `editableBy` and not from the fact
          that the read failed, because telling an operator their own list "is an
          operator's" is telling them nothing (CTO review of PR #110). */}
      {listed ? null : mayRead ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{copy.unreachable}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.unreachableNote}</p>
        </div>
      ) : (
        <RoleNote note={copy.listRole} role={identity.role} />
      )}

      {listed && !available ? (
        <section
          aria-label={copy.noServer}
          className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6"
        >
          <h2 className="text-base font-semibold">{copy.noServer}</h2>
          <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.noServerNote}</p>
        </section>
      ) : null}

      {listed && available && datasets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{copy.unreachable}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.unreachableNote}</p>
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
                  chosen={selected === dataset.datasetId}
                  {...(boundaryHref === undefined ? {} : { boundaryHref })}
                  {...(onSelect === undefined ? {} : { onSelect })}
                />
              </li>
            ))}
          </ul>

          <SettingsControl
            identity={identity}
            section="data.source"
            editableBy={editableBy}
            editable={editable}
            changed={selected !== undefined && selected !== bound}
            applyLabel={copy.bind}
            {...sectionProps(state)}
            {...(onReason === undefined ? {} : { onReason })}
            {...(onApply === undefined ? {} : { onApply })}
            {...(onDiscard === undefined ? {} : { onDiscard })}
            {...(onReload === undefined ? {} : { onReload })}
            {...(signInHref === undefined ? {} : { signInHref })}
          />

          {/* Binding nothing is a real state and the only one a console can reach
              on purpose: the agent then answers nothing, and every receipt
              already written stays exactly as it is. */}
          {operatorMay && bound !== null ? (
            <div className="rounded-xl border border-border bg-surface-1 p-5">
              <p className="max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.unbindNote}</p>
              {onSelect === undefined ? (
                <Action tone="undo" className="mt-3">
                  {copy.unbind}
                </Action>
              ) : (
                <Action tone="undo" className="mt-3" onClick={() => onSelect(null)}>
                  {copy.unbind}
                </Action>
              )}
            </div>
          ) : null}
        </section>
      )}

      {boundDataset === undefined ? null : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.syntheticTitle}>
          <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.syntheticTitle}</h2>
          <div className="mt-2.5 flex flex-wrap items-center gap-3">
            <span className="text-base font-semibold">{boundDataset.synthetic ? copy.synthetic : copy.real}</span>
            {boundDataset.synthetic ? <SyntheticDataBadge /> : null}
          </div>
          <p className="mt-2.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.syntheticNote}</p>
          {boundDataset.synthetic ? null : (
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
  chosen,
  boundaryHref,
  onSelect,
}: {
  dataset: Dataset;
  operatorMay: boolean;
  /** This is the dataset the person has chosen, which the apply would bind. */
  chosen: boolean;
  boundaryHref?: string;
  onSelect?: (datasetId: string) => void;
}) {
  const copy = operator.sources;
  /* This deployment reads this dataset, and the reader is the PSI party rather
     than MCP: a laboratory's own binding, which is the state it ships in. */
  const identifierSet = dataset.identifierCount !== undefined;
  /* Declared by the signed set and held by neither reader. The row says what
     binding it would mean and still offers it, because that is the node's answer
     to the same apply (SUP-1425). */
  const servedNowhere = dataset.declaredInBoundary && dataset.noteCount === undefined && !identifierSet;
  return (
    <article
      className={cn(
        'rounded-xl border bg-surface-1 p-5',
        dataset.bound === true || chosen ? 'border-primary-border' : 'border-border',
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-mono text-base font-semibold break-all">{dataset.datasetId}</h3>
        {dataset.bound === true ? (
          <span className="inline-flex h-6 items-center rounded-full border border-primary-border bg-primary-surface px-2 text-xs font-semibold text-primary">
            {copy.bound}
          </span>
        ) : null}
        {chosen && dataset.bound !== true ? (
          <span className="inline-flex h-6 items-center rounded-full border border-primary-border bg-primary-surface px-2 text-xs font-semibold text-primary">
            {operator.settings.changed}
          </span>
        ) : null}
        {dataset.declaredInBoundary ? null : (
          <span className="inline-flex h-6 items-center rounded-full border border-dashed border-border-strong bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
            {copy.undeclared}
          </span>
        )}
        {servedNowhere ? (
          <span className="inline-flex h-6 items-center rounded-full border border-dashed border-border-strong bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
            {copy.declaredNotServed}
          </span>
        ) : null}
        {identifierSet ? (
          <span className="inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
            {copy.identifierSet}
          </span>
        ) : null}
      </div>

      {dataset.declaredInBoundary ? null : (
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.undeclaredNote}</p>
      )}
      {servedNowhere ? (
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.declaredNotServedNote}</p>
      ) : null}
      {identifierSet ? (
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.identifierSetNote}</p>
      ) : null}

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

      {dataset.noteCount === undefined ? null : (
        <p className="mt-4 text-sm tabular-nums text-muted-foreground">
          <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.notes}</span>{' '}
          {dataset.noteCount}
        </p>
      )}

      {/* The size of an identifier set and nothing else about it: it is public in
          every candidate PSI protocol, and no identifier in the file reaches a
          document this screen reads. */}
      {dataset.identifierCount === undefined ? null : (
        <p className="mt-4 text-sm tabular-nums text-muted-foreground">
          <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.identifiers}</span>{' '}
          {dataset.identifierCount}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {operatorMay && dataset.bound !== true && dataset.declaredInBoundary ? (
          onSelect === undefined ? (
            <Action tone="quiet">{copy.choose}</Action>
          ) : (
            <Action tone="quiet" onClick={() => onSelect(dataset.datasetId)} aria-pressed={chosen}>
              {copy.choose}
            </Action>
          )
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
