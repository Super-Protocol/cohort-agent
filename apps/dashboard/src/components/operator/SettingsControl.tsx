import type { SettingsSection } from '@cohort-agent/schemas';

import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type EditableBy, type Identity, mayChange, type Role, roleForSection, stepUpForSection } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink, RoleNote, SigningNote } from './Action';
import { StepUpNote } from './SignedInAs';

/**
 * The control under a settings section, and every answer the node can give it
 * (ADR-010 §5.2–5.5, SUP-1405).
 *
 * The three settings screens have eleven sections between them and one apply
 * behind all of them, so this is written once. What it draws is the same
 * sequence every time: whose the control is, the reason the node records, the
 * apply, and then whichever of the five answers came back.
 *
 * ## Whether the control exists at all is the node's answer and not this file's
 *
 * `editableBy` is served with the settings document precisely so a console does
 * not keep a second table of who may change what (ADR-010 appendix): the node is
 * the enforcement point, and a screen that decided from its own copy would draw a
 * button the node answers 403 to — the dead control SUP-1344 removed, with a role
 * on it. So {@link mayChange} ranks the person's own `whoami` role against the
 * section's served role, and a section the document does not name gets no control
 * at any role.
 *
 * Three different absences, and each has its own sentence rather than one shrug:
 *
 * - **`editable: false`** — this deployment applies nothing, because its pack
 *   names no identity provider and it keeps no state for a change to be recorded
 *   in (§7.4). Every section is read-only and the screen says what such a
 *   deployment is, once, at the top.
 * - **a role below the section's** — the node would accept this person's token
 *   and refuse the act. The screen is the page without the control on it, with
 *   the sentence naming the role the *node* said it needs.
 * - **a section nobody may change** — `editableBy` has no row for it, so there is
 *   no role to name and the sentence does not name one.
 *
 * ## The step-up is asked before the draft, not after it
 *
 * An officer section needs an authentication inside ten minutes and the node
 * re-checks it on the apply (`SettingsApplyService.#authorize`, 403
 * `stale-auth`). A console that did not ask first would let an officer compose a
 * whole change and meet the refusal at the one moment it costs the most — so the
 * step-up panel stands where the apply would have been, and the apply is drawn
 * once the authentication is fresh again.
 */
export type SectionStage = 'read' | 'signing' | 'signed' | 'refused';

/** Which refusal came back, by what the screen has to do about it. */
export interface SectionRefusal {
  /**
   * Which refusal this is, by what the screen has to do about it.
   *
   * `stale-auth` is its own kind and not a flavour of `failed`, because `failed`
   * says the node may not have answered and an apply whose answer was lost may
   * have landed — which is true of `failed` and false of this one twice over
   * (CTO review of PR #110). Its next step is the step-up, never a re-read.
   */
  kind: 'stale' | 'stale-auth' | 'uncheckable' | 'forbidden' | 'failed' | 'state' | 'too-large';
  /** The field a 422 names, as the node named it. */
  field?: string;
  /** The node's own sentence, rendered verbatim. */
  reason?: string;
  /** The role a 403 says the section needs. */
  requiredRole?: Role;
  /**
   * The status code something in front of the node answered with, on `failed`.
   *
   * Present only where the refusal carried a body this surface does not write —
   * an HTML 502, 503 or 504 from a gateway or a proxy (SUP-1446). The panel names
   * it rather than leaving the sentence reading as though the node had answered:
   * a refusal with no JSON in it is one the node never saw.
   */
  http?: number;
}

export function SettingsControl({
  identity,
  section,
  editableBy,
  editable = true,
  changed,
  applyLabel,
  stage = 'read',
  refusal,
  reason,
  generation,
  receiptSpanId,
  signInHref,
  onReason,
  onApply,
  onDiscard,
  onReload,
  className,
}: {
  identity: Identity;
  section: SettingsSection;
  /** `editableBy` off the settings document. The node's answer, never a copy. */
  editableBy: EditableBy;
  /** `editable` off the same document: `false` applies nothing, at any role. */
  editable?: boolean;
  /** Whether this section's draft differs from what is applied. */
  changed: boolean;
  applyLabel: string;
  stage?: SectionStage;
  refusal?: SectionRefusal;
  /** The reason the node records with the generation. */
  reason?: string;
  /** The generation this apply produced, on `signed`. */
  generation?: number;
  /** The `settings.applied` span id, on `signed`. */
  receiptSpanId?: string;
  /** Where authenticating again happens. Absent in a story, where this is a frame. */
  signInHref?: string;
  onReason?: (text: string) => void;
  onApply?: () => void;
  onDiscard?: () => void;
  onReload?: () => void;
  className?: string;
}) {
  const copy = operator.settings;
  const required = roleForSection(section, editableBy);
  const allowed = editable && mayChange(identity.role, section, editableBy);
  const stepUp = allowed && stepUpForSection(identity, section, editableBy);
  const reasonId = `reason-${section}`;

  return (
    <div className={cn('grid gap-4', className)}>
      {/* `{role}` is left in the template on purpose: `RoleNote` fills it with the
          role this person actually has, which is the half of the sentence that
          tells them what to do about it. `fill` leaves an unknown placeholder
          alone, so filling `{required}` here is safe.

          Nothing at all on a deployment that applies nothing: there the sentence
          would say *changing this is an officer's* to an officer who cannot
          change it either, and what is true of every section is said once, at the
          top of the page, by `ReadOnlyDeployment`. */}
      {allowed || !editable ? null : (
        <RoleNote
          note={required === undefined ? copy.notEditable : fill(copy.role, { required: whose(required) })}
          role={identity.role}
        />
      )}

      {allowed && !stepUp ? (
        <div className="grid gap-3">
          <ReasonField id={reasonId} reason={reason} {...(onReason === undefined ? {} : { onReason })} />
          <div className="flex flex-wrap items-center gap-3">
            <Action
              tone="signing"
              disabled={!changed || (reason ?? '').trim() === '' || stage === 'signing'}
              aria-busy={stage === 'signing' || undefined}
              onClick={onApply}
            >
              {applyLabel}
            </Action>
            {changed && onDiscard !== undefined ? (
              <Action tone="quiet" onClick={onDiscard}>
                {copy.discard}
              </Action>
            ) : null}
          </div>
          <SigningNote>{copy.applyNote}</SigningNote>
          {changed && (reason ?? '').trim() === '' ? (
            <p className="max-w-[72ch] text-sm text-muted-foreground">{copy.reasonMissing}</p>
          ) : null}
        </div>
      ) : null}

      {stepUp ? <StepUpNote identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} /> : null}

      {stage === 'signing' ? <Panel title={copy.signingTitle} note={copy.signingNote} /> : null}

      {stage === 'signed' ? (
        <Panel title={copy.doneTitle} note={fill(copy.doneNote, { generation: generation ?? 0 })} tone="applied">
          {receiptSpanId === undefined ? null : (
            <>
              <p className="mt-3 font-mono text-sm break-all">{fill(copy.receipt, { span: receiptSpanId })}</p>
              <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.receiptNote}</p>
            </>
          )}
        </Panel>
      ) : null}

      {stage === 'refused' && refusal !== undefined ? (
        <SectionRefusalPanel
          refusal={refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
          {...(onReload === undefined ? {} : { onReload })}
        />
      ) : null}
    </div>
  );
}

/**
 * The reason the node records with every generation it signs.
 *
 * Extracted from {@link SettingsControl} when the peers screen landed
 * (SUP-1419): an apply on that screen is not a settings section — it has its own
 * route, its own compare-and-swap and its own 409 — and it records a reason the
 * same way, refuses without one the same way, and says so in the same two
 * sentences. Two renderings of one field would be two places for the label to
 * drift from what the node actually does with it.
 */
export function ReasonField({
  id,
  reason,
  onReason,
  className,
}: {
  id: string;
  reason?: string;
  /** Absent in a story, where this is a frame — the rule every control here follows. */
  onReason?: (text: string) => void;
  className?: string;
}) {
  const copy = operator.settings;
  return (
    <div className={className}>
      <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor={id}>
        {copy.reason}
      </label>
      <input
        id={id}
        type="text"
        value={reason ?? ''}
        readOnly={onReason === undefined}
        onChange={onReason === undefined ? undefined : (event) => onReason(event.target.value)}
        className="mt-2 block h-9 w-full max-w-[72ch] rounded-[0.5625rem] border border-border bg-surface-2 px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.reasonNote}</p>
    </div>
  );
}

/**
 * The word a sentence about whose control this is uses, from the served role.
 *
 * `an officer` / `an operator`, built from the role the **node** named rather
 * than from a word per section: a screen with its own phrase per section would
 * drift from `editableBy` the first time the appendix moves one.
 */
function whose(role: Role): string {
  const label = operator.roles[role].label.toLowerCase();
  return `${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}’s`;
}

/** Each of the four refusals, as the state it is rather than as an error. */
/**
 * One refused write, drawn as the state the node put it in.
 *
 * Exported because the key rotation is refused the same five ways and is not a
 * settings section: a second rendering of the same answers would be a second
 * reading of them, and the one that drifted would be the one nobody looked at.
 */
export function SectionRefusalPanel({
  refusal,
  identity,
  signInHref,
  onReload,
}: {
  refusal: SectionRefusal;
  identity: Identity;
  /** Where authenticating again happens. Absent in a story, where this is a frame. */
  signInHref?: string;
  onReload?: () => void;
}) {
  const copy = operator.settings;
  if (refusal.kind === 'stale-auth') {
    /* The node answered, nothing was applied, and the remedy is the officer
       proving who they are again — the same link `StepUpNote` offers, because it
       is the same ten minutes (ADR-010 §6). No re-read: there is nothing that
       could have landed. */
    return (
      <Panel title={copy.staleAuthTitle} note={copy.staleAuthNote} alert>
        {signInHref === undefined ? (
          <Action tone="signing" className="mt-4">
            {copy.staleAuthAction}
          </Action>
        ) : (
          <ActionLink tone="signing" href={signInHref} className="mt-4">
            {copy.staleAuthAction}
          </ActionLink>
        )}
      </Panel>
    );
  }
  if (refusal.kind === 'state') {
    /* The node holds the thing and refuses the act in the state it is in — the
       bootstrap session that cannot end, an id it has no store for (ADR-010
       §5.1). Nothing to re-read and nothing to authenticate again for, so the
       panel is the node's own sentence and no control: what it says is a fact
       about that session, not a step the person has left to take. */
    return (
      <Panel title={copy.stateTitle} note={copy.stateNote} alert>
        {refusal.reason === undefined ? null : (
          <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{refusal.reason}</p>
        )}
      </Panel>
    );
  }
  if (refusal.kind === 'too-large') {
    /* Refused for its size before anything parsed it — on the stand, by the
       ingress in front of the node, which an archive crosses after about six
       applied generations (SUP-1446). Nothing was applied and nothing could have
       landed, so there is no re-read and no sign-in to offer: what the panel owes
       is the one fact that makes the next step obvious, which is *where* it was
       refused. The node's own sentence is printed under it where the node is what
       refused — its body parser answers `request entity too large` — and absent
       where a hop in front of it answered HTML. */
    return (
      <Panel title={copy.tooLargeTitle} note={copy.tooLargeNote} alert>
        {refusal.reason === undefined ? null : (
          <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{refusal.reason}</p>
        )}
      </Panel>
    );
  }
  if (refusal.kind === 'stale') {
    return (
      <Panel title={copy.staleTitle} note={copy.staleNote} alert>
        {onReload === undefined ? (
          <Action tone="quiet" className="mt-4">
            {copy.staleAction}
          </Action>
        ) : (
          <Action tone="quiet" className="mt-4" onClick={onReload}>
            {copy.staleAction}
          </Action>
        )}
      </Panel>
    );
  }
  if (refusal.kind === 'uncheckable') {
    return (
      <Panel title={copy.uncheckableTitle} note={copy.uncheckableNote} alert>
        {/* The node's own message, verbatim. A refusal on this surface is a
            person's typo far more often than it is a fault, and the validator's
            sentence is the one they can act on. */}
        {refusal.reason === undefined ? null : (
          <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{refusal.reason}</p>
        )}
        {refusal.field === undefined ? null : (
          <p className="mt-3 text-sm text-muted-foreground">
            <span className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.uncheckableField}</span>{' '}
            <span className="font-mono">{refusal.field}</span>
          </p>
        )}
      </Panel>
    );
  }
  if (refusal.kind === 'forbidden') {
    return (
      <Panel
        title={copy.forbiddenTitle}
        note={fill(copy.forbiddenNote, {
          required: operator.roles[refusal.requiredRole ?? 'officer'].label.toLowerCase(),
          role: operator.roles[identity.role].label.toLowerCase(),
        })}
        alert
      />
    );
  }
  return (
    <Panel title={copy.failedTitle} note={copy.failedNote} alert>
      {/* What answered, where it was not the node. A refusal carrying no JSON at
          all came from a hop in front of the node — a gateway, a proxy, a
          balancer — and saying so is what keeps the sentence above from reading
          as an accusation against a node that was never asked (SUP-1446). */}
      {refusal.http === undefined ? null : (
        <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{fill(copy.failedGateway, { http: refusal.http })}</p>
      )}
      {onReload === undefined ? (
        <Action tone="quiet" className="mt-4">
          {copy.staleAction}
        </Action>
      ) : (
        <Action tone="quiet" className="mt-4" onClick={onReload}>
          {copy.staleAction}
        </Action>
      )}
    </Panel>
  );
}

/**
 * One answer, in the shape every answer on this surface takes.
 *
 * `alert` rather than a colour: `docs/visual-language.md` spends green, amber and
 * red on the three session outcomes and on nothing else, so a refused apply is
 * announced to a screen reader and outlined like the applied one — what tells
 * them apart is the sentence, which works in grayscale and in a recording.
 */
function Panel({
  title,
  note,
  tone,
  alert,
  children,
}: {
  title: string;
  note: string;
  tone?: 'applied';
  alert?: boolean;
  children?: React.ReactNode;
}) {
  /* A `div` and not a `section`, for the reason `StepUpNote` is one: a named
     `section` is a `region` landmark, and a screen with two refused sections
     would have two identically named ones. `role="alert"` is not a landmark, so
     a refusal is still announced. */
  return (
    <div
      {...(alert === true ? { role: 'alert' } : {})}
      className={cn(
        'rounded-xl border p-5',
        tone === 'applied' ? 'border-primary-border bg-primary-surface' : 'border-border-strong bg-surface-2',
      )}
    >
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      {children}
    </div>
  );
}

export interface SectionState {
  stage?: SectionStage;
  refusal?: SectionRefusal;
  /** The reason the node records with the generation. */
  reason?: string;
  /** The generation this apply produced, on `signed`. */
  generation?: number;
  receiptSpanId?: string;
}

/** A deployment that applies nothing, said once and at the top (ADR-010 §7.4). */
export function ReadOnlyDeployment({ className }: { className?: string }) {
  const copy = operator.settings;
  return (
    <section
      aria-label={copy.readOnlyTitle}
      className={cn('rounded-xl border border-dashed border-border-strong bg-surface-2 p-6', className)}
    >
      <h2 className="text-base font-semibold">{copy.readOnlyTitle}</h2>
      <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.readOnlyNote}</p>
    </section>
  );
}

/**
 * One field, editable for the role the node said may change its section.
 *
 * A field a role may not change is **read-only and still a field**, because
 * reading the endpoint is an operator's job and a value in a paragraph cannot be
 * selected, compared or copied the way one in a box can. What it is not is a
 * disabled control with a reason hidden in a `title` — the sentence saying whose
 * the control is stands under the card (SUP-1344).
 */
export function Field({
  id,
  label,
  value,
  applied,
  editable,
  note,
  mono,
  numeric,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  /** What is in force, shown beside a field somebody has typed over. */
  applied?: string;
  editable: boolean;
  note?: string;
  mono?: boolean;
  numeric?: boolean;
  onChange?: (value: string) => void;
}) {
  const changed = applied !== undefined && applied !== value;
  return (
    <div className="min-w-0">
      <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        {...(numeric === true ? { inputMode: 'decimal' as const } : {})}
        value={value}
        readOnly={!editable || onChange === undefined}
        onChange={onChange === undefined ? undefined : (event) => onChange(event.target.value)}
        className={cn(
          'mt-2 block h-9 w-full rounded-[0.5625rem] border px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          mono === true || numeric === true ? 'font-mono' : '',
          numeric === true ? 'tabular-nums' : '',
          editable ? 'border-border bg-surface-2' : 'border-border bg-surface-1 text-muted-foreground',
          changed ? 'border-primary-border' : '',
        )}
      />
      {changed ? (
        <p className="mt-1.5 text-sm text-muted-foreground">{fill(operator.settings.wasApplied, { value: applied })}</p>
      ) : null}
      {note === undefined ? null : (
        <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      )}
    </div>
  );
}

/** The per-section state, spread onto the control only where it was given. */
export function sectionProps(state: SectionState | undefined): Partial<{
  stage: SectionStage;
  refusal: SectionRefusal;
  reason: string;
  generation: number;
  receiptSpanId: string;
}> {
  if (state === undefined) return {};
  return {
    ...(state.stage === undefined ? {} : { stage: state.stage }),
    ...(state.refusal === undefined ? {} : { refusal: state.refusal }),
    ...(state.reason === undefined ? {} : { reason: state.reason }),
    ...(state.generation === undefined ? {} : { generation: state.generation }),
    ...(state.receiptSpanId === undefined ? {} : { receiptSpanId: state.receiptSpanId }),
  };
}
