import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type EditableBy, type Identity, may, mayChange, type OrganizationState, stepUpNeeded } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink, Confirm, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import {
  Field,
  ReadOnlyDeployment,
  type SectionRefusal,
  type SectionState,
  SettingsControl,
  sectionProps,
} from './SettingsControl';
import { SessionBanner, StepUpNote } from './SignedInAs';

/**
 * The organization itself: who runs it, under which identity provider, with which
 * key it signs, what it exports, and what survives a restart.
 *
 * ## The name and the export schedule are one apply, because they are one section
 *
 * `organizationSettingsSchema` is `{ displayName, officers, export }` and
 * `settings.apply` takes a **section**, not a field — the document signed into
 * `settings/<g>.json` is whole at every generation (ADR-010 §3.3). So the two
 * controls share one card, one reason and one apply, and the officers travel back
 * exactly as they were served. A screen with an Apply per field would be
 * promising a generation per field and producing one per section.
 *
 * ## Roles are reported here and granted elsewhere
 *
 * The officers list is **informational** and the page says so in those words
 * (§5.4): authority comes from the role claim on a verified token at the pointer
 * the signed pack names, and from nothing on this screen. It is also what the
 * node actually serves — a subject hash, and a name beside it only where this
 * deployment's own private store has one — so there is no role badge on a row: a
 * role is a property of a request's token, not of a person, and a badge here
 * would be this screen reporting something it only guesses at.
 *
 * ## Four-eyes is a row that says it is off
 *
 * `approvals.fourEyes` is served and `false`, and is not settable at any role
 * (Q20). The honest shape of a feature designed and deliberately not built is a
 * row that says so, not a section missing from the screen: a console with no
 * approvals row would let a reader conclude that one officer is all this
 * organization ever required, which is a claim nobody made.
 *
 * ## What a rotation does and does not invalidate
 *
 * Two lists and not one paragraph, because the honest answer has a surprising
 * half — *nothing* already signed is invalidated. A reader who expects a rotation
 * to lock something out is owed the sentence that says it does not, and the half
 * they will notice is the one that *does* change: which key a peer reads out of
 * this node's identity document from now on.
 */
export type OrganizationStage = 'read' | 'rotating' | 'rotated';

export function OrganizationPage({
  identity,
  organization,
  editableBy,
  editable = true,
  nameDraft,
  scheduleDraft,
  providerDraft,
  organizationState,
  providerState,
  stage = 'read',
  rotated,
  rotateReason,
  rotateRefusal,
  rotateBusy,
  exports,
  signInHref,
  onName,
  onSchedule,
  onPrivate,
  onProviderField,
  onOrganizationReason,
  onProviderReason,
  onApplyOrganization,
  onApplyProvider,
  onDiscardOrganization,
  onDiscardProvider,
  onRotate,
  onRotateReason,
  onConfirmRotate,
  onCancelRotate,
  onReload,
}: {
  identity: Identity;
  organization: OrganizationState;
  /** `editableBy` off `GET /internal/console/settings`. The node's own answer. */
  editableBy: EditableBy;
  editable?: boolean;
  nameDraft?: string;
  scheduleDraft?: OrganizationState['export'];
  providerDraft?: { issuer: string; clientId: string; roleClaim: string };
  organizationState?: SectionState;
  providerState?: SectionState;
  stage?: OrganizationStage;
  /** What the rotation answered with, on `rotated`. */
  rotated?: { kid: string; previousKid: string; generation: number };
  rotateReason?: string;
  rotateRefusal?: SectionRefusal;
  /** The node is signing the succession right now. */
  rotateBusy?: boolean;
  /**
   * The three exports and the import, where this deployment serves them.
   *
   * Absent, always, on a mounted screen in this release: the node has no
   * `GET /internal/console/export` and no `POST …/import` yet, and a control with
   * nowhere to go is not drawn (SUP-1344). The frame keeps the prop so the
   * approved design stays a story rather than being deleted and re-invented.
   */
  exports?: { setHref?: string; receiptsHref?: string; stateHref?: string; importHref?: string };
  signInHref?: string;
  onName?: (value: string) => void;
  onSchedule?: (schedule: OrganizationState['export']['schedule']) => void;
  onPrivate?: (includePrivate: boolean) => void;
  onProviderField?: (field: 'issuer' | 'clientId' | 'roleClaim', value: string) => void;
  onOrganizationReason?: (text: string) => void;
  onProviderReason?: (text: string) => void;
  onApplyOrganization?: () => void;
  onApplyProvider?: () => void;
  onDiscardOrganization?: () => void;
  onDiscardProvider?: () => void;
  onRotate?: () => void;
  onRotateReason?: (text: string) => void;
  onConfirmRotate?: () => void;
  onCancelRotate?: () => void;
  onReload?: () => void;
}) {
  const copy = operator.organization;
  const settings = operator.settings;
  const officerMay = editable && mayChange(identity.role, 'organization', editableBy);
  const providerMay = editable && mayChange(identity.role, 'identity.provider', editableBy);
  const canRotate = editable && may(identity.role, 'keys.rotate');
  const rotateStepUp = canRotate && stepUpNeeded(identity, 'keys.rotate');
  const name = nameDraft ?? organization.displayName;
  const schedule = scheduleDraft ?? organization.export;
  const provider = providerDraft ?? {
    issuer: organization.provider?.issuer ?? '',
    clientId: organization.provider?.clientId ?? '',
    roleClaim: organization.provider?.roleClaim ?? '',
  };
  const organizationChanged =
    name !== organization.displayName ||
    schedule.schedule !== organization.export.schedule ||
    schedule.includePrivate !== organization.export.includePrivate;
  const providerChanged =
    organization.provider !== undefined &&
    (provider.issuer !== organization.provider.issuer ||
      provider.clientId !== organization.provider.clientId ||
      provider.roleClaim !== organization.provider.roleClaim);

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      <PageHead title={copy.title} lede={copy.lede} />

      {editable ? null : <ReadOnlyDeployment />}

      {/* Two columns on a desk, one on a laptop. The threshold is a container
          query rather than a viewport one because this column is 256px narrower
          inside the console's nav than it is in a story, and 88rem is the width
          that folds to one column at 1440 in both. */}
      <div className="@container">
        <div className="@min-[88rem]:grid-cols-2 grid grid-cols-1 items-start gap-6">
          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.title}>
            <h2 className="text-xl leading-tight font-semibold">{copy.name}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.nameNote}</p>

            <div className="mt-5">
              <Field
                id="organization-name"
                label={copy.name}
                value={name}
                applied={organization.displayName}
                editable={officerMay}
                {...(onName === undefined ? {} : { onChange: onName })}
              />
            </div>

            <div className="mt-5 border-t border-border pt-5">
              <h3 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.schedule}</h3>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.scheduleNote}</p>
              <div className="mt-3 flex flex-wrap items-end gap-4">
                <div className="min-w-48">
                  <label className="sr-only" htmlFor="export-schedule">
                    {copy.schedule}
                  </label>
                  <select
                    id="export-schedule"
                    value={schedule.schedule}
                    disabled={!officerMay || onSchedule === undefined}
                    onChange={
                      onSchedule === undefined
                        ? undefined
                        : (event) => onSchedule(event.target.value as OrganizationState['export']['schedule'])
                    }
                    className="block h-9 w-full rounded-[0.5625rem] border border-border bg-surface-2 px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:text-muted-foreground"
                  >
                    <option value="off">{copy.scheduleOff}</option>
                    <option value="daily">{copy.scheduleDaily}</option>
                    <option value="weekly">{copy.scheduleWeekly}</option>
                  </select>
                </div>
                <label className="flex items-center gap-2.5 text-sm" htmlFor="export-private">
                  <input
                    id="export-private"
                    type="checkbox"
                    checked={schedule.includePrivate}
                    disabled={!officerMay || onPrivate === undefined}
                    onChange={onPrivate === undefined ? undefined : (event) => onPrivate(event.target.checked)}
                    className="size-4 rounded border-border accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  <span>{copy.schedulePrivate}</span>
                </label>
              </div>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
                {copy.schedulePrivateNote}
              </p>
            </div>

            <SettingsControl
              className="mt-5 border-t border-border pt-5"
              identity={identity}
              section="organization"
              editableBy={editableBy}
              editable={editable}
              changed={organizationChanged}
              applyLabel={copy.saveName}
              {...sectionProps(organizationState)}
              {...(onOrganizationReason === undefined ? {} : { onReason: onOrganizationReason })}
              {...(onApplyOrganization === undefined ? {} : { onApply: onApplyOrganization })}
              {...(onDiscardOrganization === undefined ? {} : { onDiscard: onDiscardOrganization })}
              {...(onReload === undefined ? {} : { onReload })}
              {...(signInHref === undefined ? {} : { signInHref })}
            />
          </section>

          {/* Second, not last. It is the first question an operator asks about an
              application that holds signed state, and at the bottom of a long
              column it sat below the fold at 1920 — an answer somebody has to
              scroll for is an answer they will assume (CTO review of SUP-1389). */}
          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.recoveryTitle}>
            <h2 className="text-xl leading-tight font-semibold">{copy.recoveryTitle}</h2>
            <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.recoveryNote}</p>
            <p className="mt-3 text-sm tabular-nums text-muted-foreground">
              {fill(settings.generation, { generation: organization.generation })}
            </p>
          </section>

          {organization.provider === undefined ? null : (
            <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.idp}>
              <h2 className="text-xl leading-tight font-semibold">{copy.idp}</h2>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.idpNote}</p>

              <div className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
                <Field
                  id="provider-issuer"
                  label={copy.issuer}
                  value={provider.issuer}
                  applied={organization.provider.issuer}
                  editable={providerMay}
                  mono
                  {...(onProviderField === undefined ? {} : { onChange: (value) => onProviderField('issuer', value) })}
                />
                <Field
                  id="provider-client-id"
                  label={copy.clientId}
                  value={provider.clientId}
                  applied={organization.provider.clientId}
                  editable={providerMay}
                  mono
                  {...(onProviderField === undefined
                    ? {}
                    : { onChange: (value) => onProviderField('clientId', value) })}
                />
                <Field
                  id="provider-role-claim"
                  label={copy.roleClaim}
                  value={provider.roleClaim}
                  applied={organization.provider.roleClaim}
                  editable={providerMay}
                  mono
                  {...(onProviderField === undefined
                    ? {}
                    : { onChange: (value) => onProviderField('roleClaim', value) })}
                />
                <Fact label={copy.idpEvidence}>
                  {organization.provider.evidenceDigest === undefined ? (
                    <>
                      <span className="inline-flex h-6 items-center rounded-full border border-dashed border-border-strong bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
                        {copy.idpUnpinned}
                      </span>
                      <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                        {copy.idpUnpinnedNote}
                      </span>
                    </>
                  ) : (
                    <>
                      <Identifier value={organization.provider.evidenceDigest} kind="digest" size="sm" />
                      <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                        {copy.idpEvidenceNote}
                      </span>
                    </>
                  )}
                </Fact>
              </div>

              <SettingsControl
                className="mt-5 border-t border-border pt-5"
                identity={identity}
                section="identity.provider"
                editableBy={editableBy}
                editable={editable}
                changed={providerChanged}
                applyLabel={copy.saveIdp}
                {...sectionProps(providerState)}
                {...(onProviderReason === undefined ? {} : { onReason: onProviderReason })}
                {...(onApplyProvider === undefined ? {} : { onApply: onApplyProvider })}
                {...(onDiscardProvider === undefined ? {} : { onDiscard: onDiscardProvider })}
                {...(onReload === undefined ? {} : { onReload })}
                {...(signInHref === undefined ? {} : { signInHref })}
              />
            </section>
          )}

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.officers}>
            <h2 className="text-xl leading-tight font-semibold">{copy.officers}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.officersNote}</p>
            {organization.officers.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-border-strong bg-surface-2 p-5">
                <p className="text-base font-semibold">{copy.officersEmpty}</p>
                <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
                  {copy.officersEmptyNote}
                </p>
              </div>
            ) : (
              <ul className="mt-4 grid gap-3">
                {organization.officers.map((officer) => (
                  <li key={officer.subjectHash} className="grid gap-1.5">
                    <span className="text-sm font-medium">{officer.name ?? copy.officerUnnamed}</span>
                    <Identifier value={officer.subjectHash} kind="policyHash" size="sm" tone="muted" />
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 border-t border-border pt-4">
              <p className="max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
                {fill(copy.peopleNote, { provider: organization.provider?.name ?? copy.idp })}
              </p>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.peopleAdminNote}</p>
              {organization.provider?.adminHref === undefined ? null : (
                <ActionLink href={organization.provider.adminHref} tone="quiet" className="mt-3">
                  {fill(copy.peopleAdmin, { provider: organization.provider.name })}
                </ActionLink>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.approvals}>
            <h2 className="text-xl leading-tight font-semibold">{copy.approvals}</h2>
            <div className="mt-2.5 flex flex-wrap items-center gap-3">
              <span className="inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
                {organization.fourEyes ? operator.roles.officer.label : copy.approvalsOff}
              </span>
            </div>
            <p className="mt-2.5 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.approvalsNote}</p>
            <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{copy.approvalsFixed}</p>
          </section>

          {organization.key === undefined ? null : (
            <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.key}>
              <h2 className="text-xl leading-tight font-semibold">{copy.key}</h2>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.keyNote}</p>

              <div className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
                <Fact label={copy.keyKid}>
                  <Identifier value={organization.key.kid} kind="policyHash" size="sm" />
                </Fact>
                <Fact label={copy.keySince}>
                  {organization.key.since === undefined ? (
                    <>
                      <span className="inline-flex h-6 items-center rounded-full border border-dashed border-border-strong bg-surface-2 px-2 text-xs font-semibold text-muted-foreground">
                        {copy.keyAnchored}
                      </span>
                      <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                        {copy.keyAnchoredNote}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm">{organization.key.since}</span>
                  )}
                </Fact>
                {organization.retiredKeys.length === 0 ? null : (
                  <Fact label={copy.retired} className="col-span-2">
                    <ul className="flex flex-wrap gap-2">
                      {organization.retiredKeys.map((key) => (
                        <li key={key.kid} className="flex items-center gap-2">
                          <Identifier value={key.kid} kind="policyHash" size="sm" tone="muted" />
                          {key.retired === undefined ? null : (
                            <span className="text-xs text-muted-foreground">{key.retired}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                      {copy.retiredNote}
                    </span>
                  </Fact>
                )}
              </div>

              <div className="mt-5 grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
                <div>
                  <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.rotateKeepsTitle}</p>
                  <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">{copy.rotateKeeps}</p>
                </div>
                <div>
                  <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                    {copy.rotateChangesTitle}
                  </p>
                  <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                    {copy.rotateChanges}
                  </p>
                </div>
              </div>

              {/* A rotation is an officer's write with the same step-up on it as an
                  officer section — `@RequiresRole('officer', { fresh: true })` on
                  the route — so it is asked for here too, before anything is
                  confirmed rather than after. It is not a *section*, so the
                  capability table is what says whose it is: `editableBy` has no
                  row for a write the settings document does not describe. */}
              {canRotate && rotateStepUp ? (
                <StepUpNote
                  className="mt-5"
                  identity={identity}
                  {...(signInHref === undefined ? {} : { href: signInHref })}
                />
              ) : null}
              {canRotate && !rotateStepUp && stage === 'read' ? (
                onRotate === undefined ? (
                  <Action tone="undo" className="mt-5">
                    {copy.rotate}
                  </Action>
                ) : (
                  <Action tone="undo" className="mt-5" onClick={onRotate}>
                    {copy.rotate}
                  </Action>
                )
              ) : null}
              {canRotate && !rotateStepUp && stage !== 'read' ? (
                <RotateConfirm
                  stage={stage}
                  busy={rotateBusy === true}
                  {...(rotated === undefined ? {} : { rotated })}
                  {...(rotateReason === undefined ? {} : { reason: rotateReason })}
                  {...(rotateRefusal === undefined ? {} : { refusal: rotateRefusal })}
                  {...(onRotateReason === undefined ? {} : { onReason: onRotateReason })}
                  {...(onConfirmRotate === undefined ? {} : { onConfirm: onConfirmRotate })}
                  {...(onCancelRotate === undefined ? {} : { onCancel: onCancelRotate })}
                />
              ) : null}
              {canRotate || !editable ? null : (
                <RoleNote className="mt-5" note={copy.rotateRole} role={identity.role} />
              )}
            </section>
          )}

          {exports === undefined ? null : <Exports identity={identity} exports={exports} />}
        </div>
      </div>
    </ConsoleMain>
  );
}

/**
 * The rotation's two steps, with the reason the node records between them.
 *
 * `Confirm` draws the sentence and the two buttons; what it cannot draw is the
 * reason, which the node refuses a rotation without — so the field is above the
 * confirmation, for the reason the boundary's is above its Apply: a field under
 * the control is a control that refuses and a field nobody looked at.
 */
function RotateConfirm({
  stage,
  busy,
  rotated,
  reason,
  refusal,
  onReason,
  onConfirm,
  onCancel,
}: {
  stage: OrganizationStage;
  busy: boolean;
  rotated?: { kid: string; previousKid: string; generation: number };
  reason?: string;
  refusal?: SectionRefusal;
  onReason?: (text: string) => void;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  const copy = operator.organization;
  const settings = operator.settings;
  if (stage === 'rotated' && rotated !== undefined) {
    return (
      <section
        aria-label={copy.rotateDone}
        className="mt-5 rounded-xl border border-primary-border bg-primary-surface p-5"
      >
        <h3 className="text-base font-semibold">{copy.rotateDone}</h3>
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">
          {fill(copy.rotateDoneNote, {
            generation: rotated.generation,
            previous: rotated.previousKid,
            kid: rotated.kid,
          })}
        </p>
      </section>
    );
  }
  return (
    <div className="mt-5 grid gap-4">
      <div>
        <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="rotate-reason">
          {settings.reason}
        </label>
        <input
          id="rotate-reason"
          type="text"
          value={reason ?? ''}
          readOnly={onReason === undefined}
          onChange={onReason === undefined ? undefined : (event) => onReason(event.target.value)}
          className="mt-2 block h-9 w-full max-w-[72ch] rounded-[0.5625rem] border border-border bg-surface-2 px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{settings.reasonNote}</p>
      </div>
      <Confirm
        title={copy.rotateTitle}
        note={copy.rotateNote}
        confirm={copy.rotateConfirm}
        confirmNote={copy.rotateConfirmNote}
        cancel={copy.rotateCancel}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={onCancel}
        confirmDisabled={(reason ?? '').trim() === ''}
      />
      {refusal === undefined ? null : (
        <section
          role="alert"
          aria-label={settings.failedTitle}
          className="rounded-xl border border-border-strong bg-surface-2 p-5"
        >
          <h3 className="text-base font-semibold">
            {refusal.kind === 'stale' ? settings.staleTitle : settings.failedTitle}
          </h3>
          <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">
            {refusal.kind === 'stale' ? settings.staleNote : settings.failedNote}
          </p>
          {refusal.reason === undefined ? null : (
            <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{refusal.reason}</p>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * One fact beside the fields, as a plain pair rather than a `<dt>`/`<dd>`.
 *
 * Both grids it appears in hold `<Field>` inputs too — the provider's approved
 * version sits beside its issuer, and the key's id beside its dates — and a
 * description list may contain only `dt`/`dd`. axe says so as an error, which is
 * how this was found rather than reviewed.
 */
function Fact({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</p>
      <div className="mt-1.5 min-w-0 text-sm">{children}</div>
    </div>
  );
}

/**
 * The three exports and the import — a story in this release, and not a screen.
 *
 * The node serves no `GET /internal/console/export` and no `POST …/import` yet,
 * so a mounted page passes no `exports` and this is not drawn at all: a control
 * with nowhere to go is what made the first board read as a mock-up (SUP-1344).
 * The frame is kept so that the approved design is still reviewable rather than
 * deleted and re-invented when the endpoints land.
 */
function Exports({
  identity,
  exports,
}: {
  identity: Identity;
  exports: { setHref?: string; receiptsHref?: string; stateHref?: string; importHref?: string };
}) {
  const copy = operator.organization;
  const canExportState = may(identity.role, 'export.state');
  const canExportReceipts = may(identity.role, 'export.receipts');
  return (
    <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.exports}>
      <h2 className="text-xl leading-tight font-semibold">{copy.exports}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.exportsNote}</p>

      <ul className="mt-5 grid gap-4">
        <Export
          title={copy.exportSet}
          note={copy.exportSetNote}
          {...(canExportState && exports.setHref !== undefined ? { href: exports.setHref } : {})}
        />
        <Export
          title={copy.exportReceipts}
          note={copy.exportReceiptsNote}
          {...(canExportReceipts && exports.receiptsHref !== undefined ? { href: exports.receiptsHref } : {})}
        />
        <Export
          title={copy.exportState}
          note={copy.exportStateNote}
          {...(canExportState && exports.stateHref !== undefined ? { href: exports.stateHref } : {})}
          {...(canExportState ? {} : { roleNote: copy.exportStateRole, role: identity.role })}
        />
      </ul>

      {exports.importHref === undefined ? null : (
        <div className="mt-5 border-t border-border pt-5">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.importTitle}</p>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>
          {may(identity.role, 'import.set') ? (
            <ActionLink href={exports.importHref} tone="quiet" className="mt-3">
              {copy.importAction}
            </ActionLink>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** One export, with its control or the sentence that says whose it is. */
function Export({
  title,
  note,
  href,
  roleNote,
  role,
}: {
  title: string;
  note: string;
  href?: string;
  roleNote?: string;
  role?: Parameters<typeof RoleNote>[0]['role'];
}) {
  return (
    <li className="flex flex-wrap items-start gap-4 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="min-w-64 flex-1">
        <p className="text-base font-semibold">{title}</p>
        <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
        {roleNote === undefined || role === undefined ? null : (
          <RoleNote className="mt-3" note={roleNote} role={role} />
        )}
      </div>
      {href === undefined ? null : (
        <ActionLink href={href} tone="quiet">
          {title}
        </ActionLink>
      )}
    </li>
  );
}
