import { SessionsList } from '@/components/console/SessionsList';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Identity, may, type SessionCriterion, type SessionTemplate } from '@/lib/operator';
import { fill, plural } from '@/lib/product/compose';
import type { SessionSummary } from '@/lib/room';
import { missingOf } from '@/lib/session-draft';
import { Action, ActionLink, Confirm, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { type SectionRefusal, SectionRefusalPanel } from './SettingsControl';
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
 *
 * The catalogue the options come from is the **node's**
 * (`GET /internal/console/sessions/template`, SUP-1420) and never this surface's:
 * a second list of what may be asked is a list that can disagree with the
 * enforcement point, which is the same fault `editableBy` exists to prevent on
 * the settings screens.
 *
 * And where that catalogue carries no question at all there is no form: a node
 * whose pack holds no study brief serves no `parameters`, so the start is not
 * offered and the screen says which deployment this is (SUP-1454).
 *
 * ## The running card is a fact, not a stage
 *
 * What is running is the node's answer and not something this screen remembers
 * doing: an operator who reloads the page, or who opens the console on a session
 * a peer started under an id of its own, has to see it — so the card is drawn
 * whenever the list has an open session in it, and the start stays beside it
 * (SUP-1420). It was a `stage` in the approved frame, and a stage is exactly what
 * a reload loses.
 *
 * ## It holds no state
 *
 * Every control takes a handler and a handler that is absent is a frame rather
 * than a control — the rule every component of this console follows. The
 * conversation with the node is `LiveSessions`'s.
 */
export type SessionsStage = 'list' | 'template' | 'starting' | 'stopping';

export function SessionsPage({
  identity,
  sessions,
  template,
  brief = true,
  stage = 'list',
  running,
  refusal,
  started,
  rerunning = false,
  sessionHrefs,
  roomHref,
  boundaryHref,
  signInHref,
  onStart,
  onOutputKind,
  onClass,
  onPeer,
  onCriterion,
  onCriterionValue,
  onLaunch,
  onDiscard,
  onStop,
  onConfirmStop,
  onCancelStop,
  onRerun,
  onReload,
}: {
  identity: Identity;
  sessions: readonly SessionSummary[];
  /** What a new session would be started with. */
  template?: SessionTemplate;
  /**
   * Whether this node carries a study brief at all (SUP-1454).
   *
   * `false` where `GET /internal/console/sessions/template` serves no
   * `parameters`: the question a session asks is the brief's, so such a node has
   * none, and the start is not offered. It was offered, and the form behind it
   * drew an empty *What to ask about* over a *Start the session* that nothing
   * could enable — a dead end ending on a sentence that blamed the operator for
   * not choosing what they were never offered.
   *
   * Not a permission and not a fault: every laboratory of a cohort is in this
   * state, and it is the half of the product they have. The screen says which
   * deployment this is, as the agent settings say a pack declares no model.
   */
  brief?: boolean;
  stage?: SessionsStage;
  /**
   * The session that is running, and what a stop of it would close.
   *
   * `stoppable` is `false` for the session this deployment falls back to, which
   * cannot end while everything unbound still files into it (ADR-010 §5.1). The
   * control is then absent and the reason is on the screen, because a disabled
   * button with a `title` on it is a reason that does not exist in a recording.
   */
  running?: { id: string; startedAt: string; stoppable?: boolean; open?: { agreements: number; gateSessions: number } };
  /** How the node refused the last start or stop, drawn as the state it is. */
  refusal?: SectionRefusal;
  /** What the node answered the last start with: the id it minted and whom it asks. */
  started?: { id: string; asking: readonly string[] };
  /**
   * A re-run this screen is waiting for the node's answer to.
   *
   * Its own flag and not a stage: a re-run has no form to be busy in — it asks the
   * parameters this screen already asked with — so the control it was pressed on
   * is what says so, and is disabled while it says it (CTO review of PR #132).
   */
  rerunning?: boolean;
  sessionHrefs?: Readonly<Record<string, string | undefined>>;
  roomHref?: string;
  boundaryHref?: string;
  /** Where authenticating again happens. Absent in a story, where this is a frame. */
  signInHref?: string;
  onStart?: () => void;
  onOutputKind?: (kind: string) => void;
  onClass?: (id: string, selected: boolean) => void;
  onPeer?: (organization: string, selected: boolean) => void;
  onCriterion?: (id: string, selected: boolean) => void;
  onCriterionValue?: (id: string, value: string, selected: boolean) => void;
  onLaunch?: () => void;
  onDiscard?: () => void;
  onStop?: () => void;
  onConfirmStop?: () => void;
  onCancelStop?: () => void;
  onRerun?: () => void;
  onReload?: () => void;
}) {
  const operatorMay = may(identity.role, 'sessions.run');
  /**
   * Whether a stop of the session that is running is drawn at all (SUP-1443).
   *
   * Two facts, and the card used to be gated on one of them. `stoppable` is the
   * node's answer about the **session** — the one this deployment falls back to
   * has no end to write — and the role is the node's answer about the **person**:
   * `POST /internal/console/sessions/<id>/stop` is the same `sessions.run` the
   * start is, and a viewer is refused it with `requiredRole: operator` on the
   * reason. So a viewer was drawn the one control on this console that was both
   * a dead button and a 403, beside the sentence saying they may not run a
   * session (ADR-010 §1.2, SUP-1344's rule).
   *
   * It gates **this button** and nothing else. Neither half of it gates the
   * confirmation the button opens — the second step below says why.
   */
  const mayStop = operatorMay && running !== undefined && running.stoppable !== false;
  const copy = operator.sessions;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede}>
        {operatorMay && brief && stage === 'list' ? (
          <Action tone="quiet" {...(onStart === undefined ? {} : { onClick: onStart })}>
            {copy.start}
          </Action>
        ) : null}
      </PageHead>

      {/* A role that may not start a session reads why — unless this deployment
          has no session to start, which is the sentence below. One absent
          control, so one sentence, and the deployment's own is the stronger of
          the two: a laboratory's operator is not short of a permission to ask
          the question their organization does not ask. The running card follows
          the same rule for a session that cannot be stopped. */}
      {brief && !operatorMay ? <RoleNote note={copy.startNote} role={identity.role} /> : null}

      {/* A node with no study brief has no question, so there is no start and no
          form — the screen says which deployment this is instead of drawing a
          *Start the session* nothing can enable (SUP-1454). */}
      {brief ? null : (
        <section
          className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6"
          aria-label={copy.noBrief}
        >
          <h2 className="text-xl leading-tight font-semibold">{copy.noBrief}</h2>
          <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.noBriefNote}</p>
        </section>
      )}

      {(stage === 'template' || stage === 'starting') && template !== undefined ? (
        <TemplateForm
          template={template}
          starting={stage === 'starting'}
          {...(boundaryHref === undefined ? {} : { boundaryHref })}
          {...(onOutputKind === undefined ? {} : { onOutputKind })}
          {...(onClass === undefined ? {} : { onClass })}
          {...(onPeer === undefined ? {} : { onPeer })}
          {...(onCriterion === undefined ? {} : { onCriterion })}
          {...(onCriterionValue === undefined ? {} : { onCriterionValue })}
          {...(onLaunch === undefined ? {} : { onLaunch })}
          {...(onDiscard === undefined ? {} : { onDiscard })}
        />
      ) : null}

      {stage === 'list' && running !== undefined ? (
        <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={copy.running}>
          <h2 className="text-xl leading-tight font-semibold">{copy.running}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{fill(copy.runningNote, { when: running.startedAt })}</p>
          {started === undefined ? null : (
            <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">
              {fill(copy.startedNote, { id: started.id, asking: started.asking.join(', ') })}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {roomHref === undefined ? null : <ActionLink href={roomHref}>{copy.open}</ActionLink>}
            {mayStop ? (
              <Action tone="undo" {...(onStop === undefined ? {} : { onClick: onStop })}>
                {copy.stop}
              </Action>
            ) : null}
          </div>
          {/* A session that cannot be stopped says so where the control would have
              been, and says which session it is: the one everything unbound files
              into, which is a fact about this deployment and not a permission
              (ADR-010 §5.1). A role that may not stop anything reads the other
              sentence — and never both, because there is one absent control and
              the deployment's own reason for it is the stronger of the two. */}
          {running.stoppable === false ? (
            <p className="mt-4 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.notStoppable}</p>
          ) : operatorMay ? null : (
            <RoleNote className="mt-4" note={copy.stopRole} role={identity.role} />
          )}
        </section>
      ) : null}

      {/* The stage, and neither half of {@link mayStop}: this is the way back.
          Both facts the button is gated on are **polled** — the list every five
          seconds and `/api/whoami` every thirty (`useWhoAmI.ts`) — so either can
          change under an open confirmation: a second tab stops the session, or
          an officer takes the role away. A confirmation that vanished then would
          leave `stage` at `stopping` with no running card (it needs `list`), no
          start and nothing to cancel with, and nothing on this screen calls
          `setStage('list')` — the reload-only state the CTO review of PR #132
          took off this page. Confirming either one is the node's 409 or its 403,
          which `LiveSessions` draws as the refusal panel and returns to the page
          with. The entry control is what a role gates, the same way the template
          stage above is reached only through a start a viewer is not drawn
          (CTO review of PR #143). */}
      {stage === 'stopping' && running !== undefined ? (
        <Confirm
          title={copy.stopTitle}
          {...(running.open === undefined
            ? {}
            : {
                impact: fill(copy.stopImpact, {
                  agreements: plural(running.open.agreements, 'agreement'),
                  runs: plural(running.open.gateSessions, 'run'),
                }),
              })}
          note={copy.stopNote}
          confirm={copy.stopConfirm}
          confirmNote={copy.stopConfirmNote}
          cancel={copy.stopCancel}
          {...(onConfirmStop === undefined ? {} : { onConfirm: onConfirmStop })}
          {...(onCancelStop === undefined ? {} : { onCancel: onCancelStop })}
        />
      ) : null}

      {refusal === undefined ? null : (
        <SectionRefusalPanel
          refusal={refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
          {...(onReload === undefined ? {} : { onReload })}
        />
      )}

      {/* The page head already reads *Sessions*; the table does not say it twice. */}
      <SessionsList sessions={sessions} hrefs={sessionHrefs} heading={false} />

      {/* Not on a node that states no brief: a deployment with no question to
          ask has none to ask again, and the card would promise *starts a new
          session with the same parameters* under the sentence saying this
          organization asks nothing (SUP-1454). */}
      {operatorMay && brief && sessions.length > 0 ? (
        <div className="rounded-xl border border-border bg-surface-1 p-4">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.rerun}</p>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.rerunNote}</p>
          {/* Only where there is something to run again: the parameters of the
              session this screen started. The node serves a session's parameters
              as a hash and not as a document, so a row this browser did not start
              has nothing here to re-run from, and a control that claimed otherwise
              would be re-running the brief under another session's name. */}
          {onRerun === undefined ? null : (
            <Action
              tone="quiet"
              className="mt-3"
              disabled={rerunning}
              aria-busy={rerunning || undefined}
              onClick={onRerun}
            >
              {rerunning ? copy.launching : copy.rerunAction}
            </Action>
          )}
        </div>
      ) : null}
    </ConsoleMain>
  );
}

/**
 * The template, which is five questions and the bound each of them has.
 *
 * Native controls — a radio group, checkboxes — rather than anything built out of
 * a `div`. Every one of them is reachable by keyboard before a line of this file
 * is written, and the one a person uses most is the one whose bound is on the
 * label beside it.
 *
 * The smallest group is **not** one of the five. It is the brief's floor, which
 * `sessionParametersSchema` carries no field for, and an operator who could lower
 * it here would be editing the boundary from the session screen. It is stated,
 * beside the passport bound that holds it, exactly as the agent settings state
 * what the node serves nothing for.
 */
function TemplateForm({
  template,
  starting,
  boundaryHref,
  onOutputKind,
  onClass,
  onPeer,
  onCriterion,
  onCriterionValue,
  onLaunch,
  onDiscard,
}: {
  template: SessionTemplate;
  starting: boolean;
  boundaryHref?: string;
  onOutputKind?: (kind: string) => void;
  onClass?: (id: string, selected: boolean) => void;
  onPeer?: (organization: string, selected: boolean) => void;
  onCriterion?: (id: string, selected: boolean) => void;
  onCriterionValue?: (id: string, value: string, selected: boolean) => void;
  onLaunch?: () => void;
  onDiscard?: () => void;
}) {
  const copy = operator.sessions;
  const missing = missingOf(template);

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
                  checked={kind === template.outputKind}
                  readOnly={onOutputKind === undefined}
                  onChange={onOutputKind === undefined ? undefined : () => onOutputKind(kind)}
                  className="size-4 accent-primary"
                />
                <span className="font-mono">{kind}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {/* Stated, not asked. `minimum` is the brief's floor and `kMin`/`kMax` are
            the passport scope that holds it; a deployment with no brief has
            neither and the block is absent rather than zero. */}
        {template.minimum === undefined ? null : (
          <div>
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.minimum}</p>
            <p className="mt-2.5 font-mono text-sm tabular-nums">{template.minimum}</p>
            <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
              {template.kMin === undefined || template.kMax === undefined
                ? copy.minimumNote
                : `${fill(copy.bounds, { kMin: template.kMin, kMax: template.kMax })}. ${copy.minimumNote}`}
            </p>
          </div>
        )}

        <fieldset>
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.classes}</legend>
          <ul className="mt-2.5 grid gap-2">
            {template.classes.map((attribute) => (
              <li key={attribute.id}>
                <label className={cn('flex items-center gap-2 text-sm', !attribute.declared && 'opacity-60')}>
                  <input
                    type="checkbox"
                    checked={attribute.selected}
                    disabled={!attribute.declared}
                    readOnly={onClass === undefined}
                    onChange={
                      onClass === undefined ? undefined : (event) => onClass(attribute.id, event.target.checked)
                    }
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
              <li key={peer.organization}>
                <label className={cn('flex items-center gap-2 text-sm', !peer.approved && 'opacity-60')}>
                  <input
                    type="checkbox"
                    checked={peer.selected}
                    disabled={!peer.approved}
                    readOnly={onPeer === undefined}
                    onChange={
                      onPeer === undefined ? undefined : (event) => onPeer(peer.organization, event.target.checked)
                    }
                    className="size-4 accent-primary"
                  />
                  <span>{peer.name}</span>
                  {peer.approved ? null : <span className="text-xs text-muted-foreground">{copy.peersUnapproved}</span>}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset className="col-span-2">
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.criteria}</legend>
          <p className="mt-1.5 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.criteriaNote}</p>
          <ul className="mt-2.5 grid gap-3">
            {template.criteria.map((criterion) => (
              <li key={criterion.id} className="rounded-[0.5625rem] border border-border bg-surface-2 p-3">
                <CriterionRow
                  criterion={criterion}
                  {...(onCriterion === undefined ? {} : { onCriterion })}
                  {...(onCriterionValue === undefined ? {} : { onCriterionValue })}
                />
              </li>
            ))}
          </ul>
        </fieldset>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-5">
        <Action
          tone="signing"
          disabled={starting || missing !== undefined}
          aria-busy={starting || undefined}
          {...(onLaunch === undefined ? {} : { onClick: onLaunch })}
        >
          {starting ? copy.launching : copy.launch}
        </Action>
        {starting || onDiscard === undefined ? null : (
          <Action tone="quiet" onClick={onDiscard}>
            {copy.cancel}
          </Action>
        )}
        {boundaryHref === undefined ? null : (
          <ActionLink href={boundaryHref} tone="quiet">
            {operator.sources.openBoundary}
          </ActionLink>
        )}
        {/* What the node's own `min(1)` would refuse, said before the control is
            pressed rather than discovered from a 400. */}
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          {missing === undefined ? copy.launchingNote : copy.missing[missing]}
        </p>
      </div>
    </section>
  );
}

/**
 * One criterion: whether this session asks it, and which members of its closed
 * domain.
 *
 * A criterion the published vocabulary does not name cannot be asked at all — it
 * is the fourth thing the node checks, and a row that offered it would be a row
 * whose submit is a 422 on `parameters.criteria`. One the vocabulary names but
 * closes no domain for is shown as the brief states it: a range is a range, and
 * members drawn under it would change what the comparison is.
 */
function CriterionRow({
  criterion,
  onCriterion,
  onCriterionValue,
}: {
  criterion: SessionCriterion;
  onCriterion?: (id: string, selected: boolean) => void;
  onCriterionValue?: (id: string, value: string, selected: boolean) => void;
}) {
  const copy = operator.sessions;
  const asked = criterion.selected && criterion.named;

  return (
    <>
      <label className={cn('flex flex-wrap items-center gap-2 text-sm', !criterion.named && 'opacity-60')}>
        <input
          type="checkbox"
          checked={criterion.selected}
          disabled={!criterion.named}
          readOnly={onCriterion === undefined}
          onChange={onCriterion === undefined ? undefined : (event) => onCriterion(criterion.id, event.target.checked)}
          className="size-4 accent-primary"
        />
        <span className="font-mono font-medium">{criterion.id}</span>
        <span className="text-xs text-muted-foreground">{criterion.op}</span>
        {criterion.literal === undefined ? null : <span className="font-mono text-xs">{criterion.literal}</span>}
        {criterion.named ? null : <span className="text-xs text-muted-foreground">{copy.criteriaUnnamed}</span>}
      </label>
      {criterion.values.length === 0 ? null : (
        <div className={cn('mt-2.5 flex flex-wrap gap-4 pl-6', !asked && 'opacity-60')}>
          {criterion.values.map((member) => (
            <label key={member.value} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={member.selected}
                disabled={!asked}
                readOnly={onCriterionValue === undefined}
                onChange={
                  onCriterionValue === undefined
                    ? undefined
                    : (event) => onCriterionValue(criterion.id, member.value, event.target.checked)
                }
                className="size-4 accent-primary"
              />
              <span className="font-mono">{member.value}</span>
            </label>
          ))}
        </div>
      )}
    </>
  );
}
