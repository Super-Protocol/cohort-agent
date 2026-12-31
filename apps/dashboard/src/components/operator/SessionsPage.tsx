import { SessionsList } from '@/components/console/SessionsList';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Identity, may, type SessionTemplate } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import type { SessionSummary } from '@/lib/room';
import { Action, ActionLink, Confirm, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { SessionBanner } from './SignedInAs';

/**
 * Starting something, which is the operator's half of the product.
 *
 * The list is the read-only console's own table (`SessionsList`, SUP-1309) and is
 * not redrawn here: a session row is a session row, and the only thing this
 * release changes about it is that there are now many of them, which is a story
 * rather than a design. What is new is above it — the template a session is
 * started from, and the two controls that stop and re-run one.
 *
 * ## Why the form cannot build a question the boundary forbids
 *
 * Every option offered is one the applied sentence permits and the passport scope
 * bounds (ADR-010 §5.1). That is not a convenience: a form that offered
 * `minSampleSize: 5` against a boundary whose floor is 10 would be a form whose
 * submit is a 422, and the person filling it in would learn their own
 * organization's rule by being refused by it. The bounds are stated on the field
 * rather than enforced silently, so the reason a value is missing is on the
 * screen and not in a validator.
 */
export type SessionsStage = 'list' | 'template' | 'starting' | 'running' | 'stopping';

export function SessionsPage({
  identity,
  sessions,
  template,
  stage = 'list',
  running,
  sessionHrefs,
  roomHref,
  boundaryHref,
}: {
  identity: Identity;
  sessions: readonly SessionSummary[];
  /** What a new session would be started with. */
  template?: SessionTemplate;
  stage?: SessionsStage;
  /** The session the `running` and `stopping` stages are about. */
  running?: { id: string; startedAt: string };
  sessionHrefs?: Readonly<Record<string, string | undefined>>;
  roomHref?: string;
  boundaryHref?: string;
}) {
  const operatorMay = may(identity.role, 'sessions.run');
  const copy = operator.sessions;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede}>
        {operatorMay && stage === 'list' ? <Action tone="quiet">{copy.start}</Action> : null}
      </PageHead>

      {operatorMay ? null : <RoleNote note={copy.startNote} role={identity.role} />}

      {(stage === 'template' || stage === 'starting') && template !== undefined ? (
        <TemplateForm template={template} starting={stage === 'starting'} boundaryHref={boundaryHref} />
      ) : null}

      {stage === 'running' && running !== undefined ? (
        <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={copy.running}>
          <h2 className="text-xl leading-tight font-semibold">{copy.running}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{fill(copy.runningNote, { when: running.startedAt })}</p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {roomHref === undefined ? null : <ActionLink href={roomHref}>{copy.open}</ActionLink>}
            <Action tone="undo">{copy.stop}</Action>
          </div>
        </section>
      ) : null}

      {stage === 'stopping' ? (
        <Confirm
          title={copy.stopTitle}
          note={copy.stopNote}
          confirm={copy.stopConfirm}
          confirmNote={copy.stopConfirmNote}
          cancel={copy.stopCancel}
        />
      ) : null}

      <SessionsList sessions={sessions} hrefs={sessionHrefs} />

      {operatorMay && sessions.length > 0 ? (
        <div className="rounded-xl border border-border bg-surface-1 p-4">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.rerun}</p>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.rerunNote}</p>
        </div>
      ) : null}
    </ConsoleMain>
  );
}

/**
 * The template, which is four questions and the bound each of them has.
 *
 * Native controls — a radio group, checkboxes, a number field — rather than
 * anything built out of a `div`. Every one of them is reachable by keyboard
 * before a line of this file is written, and the one a person uses most is the
 * one whose bound is on the label beside it.
 */
function TemplateForm({
  template,
  starting,
  boundaryHref,
}: {
  template: SessionTemplate;
  starting: boolean;
  boundaryHref?: string;
}) {
  const copy = operator.sessions;
  return (
    <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={copy.parameters}>
      <h2 className="text-xl leading-tight font-semibold">{copy.parameters}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.parametersNote}</p>

      <div className="mt-5 grid grid-cols-2 gap-6 *:min-w-0">
        <fieldset>
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.kind}</legend>
          <div className="mt-2.5 flex flex-wrap gap-4">
            {template.outputKinds.map((kind) => (
              <label key={kind} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="output-kind"
                  value={kind}
                  defaultChecked={kind === template.outputKind}
                  className="size-4 accent-primary"
                />
                <span className="font-mono">{kind}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="session-minimum">
            {copy.minimum}
          </label>
          <div className="mt-2.5 flex flex-wrap items-center gap-3">
            <input
              id="session-minimum"
              type="number"
              min={template.kMin}
              max={template.kMax}
              defaultValue={template.minimum}
              className="h-9 w-28 rounded-[0.5625rem] border border-border bg-surface-2 px-3 font-mono text-sm tabular-nums text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
            <span className="text-sm text-muted-foreground">
              {fill(copy.bounds, { kMin: template.kMin, kMax: template.kMax })}
            </span>
          </div>
        </div>

        <fieldset>
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.classes}</legend>
          <ul className="mt-2.5 grid gap-2">
            {template.classes.map((attribute) => (
              <li key={attribute.id}>
                <label className={cn('flex items-center gap-2 text-sm', !attribute.declared && 'opacity-60')}>
                  <input
                    type="checkbox"
                    defaultChecked={attribute.selected}
                    disabled={!attribute.declared}
                    className="size-4 accent-primary"
                  />
                  <span className="font-mono">{attribute.id}</span>
                  {attribute.declared ? null : (
                    <span className="text-xs text-muted-foreground">{copy.classesUndeclared}</span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset>
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.peers}</legend>
          <ul className="mt-2.5 grid gap-2">
            {template.peers.map((peer) => (
              <li key={peer.hostname}>
                <label className={cn('flex items-center gap-2 text-sm', !peer.approved && 'opacity-60')}>
                  <input
                    type="checkbox"
                    defaultChecked={peer.selected}
                    disabled={!peer.approved}
                    className="size-4 accent-primary"
                  />
                  <span>{peer.name}</span>
                  {peer.approved ? null : <span className="text-xs text-muted-foreground">{copy.peersUnapproved}</span>}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-5">
        <Action tone="signing" disabled={starting} aria-busy={starting || undefined}>
          {starting ? copy.launching : copy.launch}
        </Action>
        {boundaryHref === undefined ? null : (
          <ActionLink href={boundaryHref} tone="quiet">
            {operator.sources.openBoundary}
          </ActionLink>
        )}
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{copy.launchingNote}</p>
      </div>
    </section>
  );
}
