import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type EditableBy, type Identity, may, mayChange, type OrganizationState, stepUpNeeded } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink, Confirm, RoleNote, SigningNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import {
  Field,
  ReadOnlyDeployment,
  type SectionRefusal,
  SectionRefusalPanel,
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
  exportHrefs,
  importState,
  importFile,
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
  onChooseArchive,
  onImport,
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
   * Where this container relays the node's export route, for the two downloads.
   *
   * Absent in a story, where this is a frame: the rule every control on this
   * surface follows, and the link becomes a button that navigates nowhere rather
   * than disappearing — the section is what the story is about.
   */
  exportHrefs?: { archive: string; withPrivateStore: string };
  /** The import's conversation with the node. */
  importState?: ImportState;
  /** The archive an officer has chosen, by the name their own filesystem gave it. */
  importFile?: string;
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
  /** The file an officer picked, or nothing where they cleared the control. */
  onChooseArchive?: (file: File | null) => void;
  onImport?: () => void;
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
                  identity={identity}
                  stage={stage}
                  busy={rotateBusy === true}
                  {...(signInHref === undefined ? {} : { signInHref })}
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

          {/* Nothing on a deployment that applies nothing: its pack names no
              identity provider, so the node answers both routes 404
              `no-identity-provider` and there is no archive to take or to bring
              back. A card with two dead downloads on it is what SUP-1344
              removed. */}
          {editable ? (
            <Archive
              identity={identity}
              {...(exportHrefs === undefined ? {} : { exportHrefs })}
              {...(importState === undefined ? {} : { importState })}
              {...(importFile === undefined ? {} : { file: importFile })}
              {...(signInHref === undefined ? {} : { signInHref })}
              {...(onChooseArchive === undefined ? {} : { onChoose: onChooseArchive })}
              {...(onImport === undefined ? {} : { onImport })}
            />
          ) : null}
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
  identity,
  stage,
  busy,
  rotated,
  reason,
  refusal,
  signInHref,
  onReason,
  onConfirm,
  onCancel,
}: {
  identity: Identity;
  stage: OrganizationStage;
  busy: boolean;
  rotated?: { kid: string; previousKid: string; generation: number };
  reason?: string;
  refusal?: SectionRefusal;
  signInHref?: string;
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
      {/* The same panel the five sections draw, and not a second reading of the
          same five answers: a rotation is refused the same ways — a 409 on the
          counter it shares, a 403 `stale-auth` when the officer's ten minutes
          ran out mid-confirmation — and the copy for each has one home. */}
      {refusal === undefined ? null : (
        <SectionRefusalPanel
          refusal={refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
        />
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
 * The archive: the two downloads, and the way one comes back (ADR-010 §3.7,
 * SUP-1429).
 *
 * ## Two downloads, because the node serves one route
 *
 * Until 0.2.1 this frame described three exports — the signed set, the receipts
 * and the state archive — and drew none of them. There is one route. The archive
 * carries both chains whole, every generation's signed set, the ledger bundle as
 * it is served and the public halves of the keys those signatures resolve
 * against; `?includePrivate=true` adds the private store and changes nothing
 * else. So the screen offers what the node has: the published archive, and the
 * same archive with the tokens in it.
 *
 * ## The one of them that asks for a sign-in says so before the button
 *
 * An export authorizes nothing, so the archive itself carries no step-up. The
 * private store is a file of bearer credentials and the node refuses that one
 * behind an authentication older than ten minutes — on the service rather than on
 * the route, because a route decorator cannot see a query parameter. An officer
 * who met that as a refusal *after* pressing the button would have learnt
 * nothing about the button beside it, which still works.
 *
 * ## The import is the widest write here and the one panel that is not the node's
 *
 * Everything the node refuses is drawn by {@link SectionRefusalPanel}, whose
 * uncheckable sentence ends on *"this is the node's own answer"* — true of the
 * 422 `field: officer` an archive another officer signed comes back as, and false
 * of a file this console could not parse. A local failure gets its own panel,
 * because attributing this screen's sentence to the node would be the one thing
 * this surface may never do.
 */
export interface ImportState {
  stage?: 'read' | 'sending' | 'imported' | 'refused' | 'unreadable';
  /** What the node answered, on `imported`. */
  imported?: { generation: number; source: string; sourceGeneration: number; receiptSpanId: string };
  /** The node's refusal, on `refused`. */
  refusal?: SectionRefusal;
  /** Why this console could not read the file, in its own words, on `unreadable`. */
  unreadable?: string;
}

function Archive({
  identity,
  exportHrefs,
  importState,
  file,
  signInHref,
  onChoose,
  onImport,
}: {
  identity: Identity;
  exportHrefs?: { archive: string; withPrivateStore: string };
  importState?: ImportState;
  file?: string;
  signInHref?: string;
  onChoose?: (file: File | null) => void;
  onImport?: () => void;
}) {
  const copy = operator.organization;
  const settings = operator.settings;
  const canExport = may(identity.role, 'export.archive');
  const canImport = may(identity.role, 'import.set');
  /* One condition, because both gated controls are an officer's and both are the
     same ten minutes. The sentence saying why stands at each of them and the
     button that fixes it stands once, at the foot of the card: two identical
     step-up panels on one card would be the same remedy offered twice. */
  const stepUp = stepUpNeeded(identity, 'export.private');
  const stage = importState?.stage ?? 'read';

  return (
    <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.exports}>
      <h2 className="text-xl leading-tight font-semibold">{copy.exports}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.exportsNote}</p>

      {canExport ? (
        <ul className="mt-5 grid gap-4">
          <Download
            title={copy.exportArchive}
            note={copy.exportArchiveNote}
            action={copy.exportArchiveAction}
            {...(exportHrefs === undefined ? {} : { href: exportHrefs.archive })}
          />
          <Download
            title={copy.exportPrivate}
            note={copy.exportPrivateNote}
            action={copy.exportPrivateAction}
            {...(stepUp || exportHrefs === undefined ? {} : { href: exportHrefs.withPrivateStore })}
            {...(stepUp ? { gate: copy.exportPrivateStepUp } : {})}
          />
        </ul>
      ) : (
        <RoleNote className="mt-5" note={copy.exportRole} role={identity.role} />
      )}

      <div className="mt-5 border-t border-border pt-5">
        <h3 className="text-base font-semibold">{copy.importTitle}</h3>
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>

        {canImport ? null : <RoleNote className="mt-4" note={copy.importRole} role={identity.role} />}

        {canImport && stepUp ? (
          <p className="mt-4 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importStepUp}</p>
        ) : null}

        {canImport && !stepUp ? (
          <div className="mt-4 grid gap-3">
            <div>
              <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="archive-file">
                {copy.importFile}
              </label>
              <input
                id="archive-file"
                type="file"
                accept="application/json,.json"
                disabled={onChoose === undefined}
                onChange={onChoose === undefined ? undefined : (event) => onChoose(event.target.files?.[0] ?? null)}
                className="mt-2 block w-full max-w-[72ch] rounded-[0.5625rem] border border-border bg-surface-2 px-3 py-1.5 text-sm text-foreground file:mr-3 file:rounded-[0.4375rem] file:border file:border-border-strong file:bg-surface-1 file:px-3 file:py-1 file:text-sm file:font-semibold file:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importFileNote}</p>
              {file === undefined ? null : (
                <p className="mt-1.5 max-w-[72ch] text-sm text-muted-foreground">{fill(copy.importChosen, { file })}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Action
                tone="signing"
                disabled={file === undefined || stage === 'sending'}
                aria-busy={stage === 'sending' || undefined}
                {...(onImport === undefined ? {} : { onClick: onImport })}
              >
                {copy.importAction}
              </Action>
            </div>
            <SigningNote>{copy.importActionNote}</SigningNote>
          </div>
        ) : null}

        {stage === 'sending' ? <ImportPanel title={copy.importSendingTitle} note={copy.importSendingNote} /> : null}

        {stage === 'imported' && importState?.imported !== undefined ? (
          <ImportPanel
            title={copy.importDoneTitle}
            note={fill(copy.importDoneNote, {
              generation: importState.imported.generation,
              source: importState.imported.source,
              sourceGeneration: importState.imported.sourceGeneration,
            })}
            tone="applied"
          >
            <p className="mt-3 font-mono text-sm break-all">
              {fill(settings.receipt, { span: importState.imported.receiptSpanId })}
            </p>
            <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{settings.receiptNote}</p>
          </ImportPanel>
        ) : null}

        {stage === 'unreadable' ? (
          <ImportPanel title={copy.importUnreadableTitle} note={copy.importUnreadableNote} alert>
            {importState?.unreadable === undefined ? null : (
              <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{importState.unreadable}</p>
            )}
          </ImportPanel>
        ) : null}

        {stage === 'refused' && importState?.refusal !== undefined ? (
          <div className="mt-4">
            <SectionRefusalPanel
              refusal={importState.refusal}
              identity={identity}
              {...(signInHref === undefined ? {} : { signInHref })}
            />
          </div>
        ) : null}
      </div>

      {/* The one button behind both gated controls, once. */}
      {stepUp ? (
        <StepUpNote className="mt-5" identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      ) : null}
    </section>
  );
}

/**
 * One download, with its control or the sentence that says what stands in front
 * of it.
 *
 * `gate` is not a disabled button with a reason in a `title`: the private archive
 * behind a stale authentication is a control the node would refuse, and the rule
 * this console has followed since SUP-1344 is that such a control is a sentence.
 */
function Download({
  title,
  note,
  action,
  href,
  gate,
}: {
  title: string;
  note: string;
  action: string;
  href?: string;
  gate?: string;
}) {
  return (
    <li className="flex flex-wrap items-start gap-4 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="min-w-64 flex-1">
        <p className="text-base font-semibold">{title}</p>
        <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
        {gate === undefined ? null : (
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{gate}</p>
        )}
      </div>
      {gate === undefined ? (
        href === undefined ? (
          <Action tone="quiet">{action}</Action>
        ) : (
          /* `download` rather than a `fetch`: what the officer wants is a file on
             their disk, and the relay answers with `content-disposition` so the
             browser saves it and the screen stays where it was. */
          <ActionLink href={href} download tone="quiet">
            {action}
          </ActionLink>
        )
      ) : null}
    </li>
  );
}

/**
 * One answer about the import, in the shape every answer on this surface takes.
 *
 * The same panel `SettingsControl` draws and a copy of it rather than a shared
 * one, for the reason it is private there: it is four lines of markup, and the
 * alternative was exporting a layout primitive from a module whose subject is the
 * settings applies. What is shared is the thing that matters — every refusal the
 * *node* produces goes through `SectionRefusalPanel`.
 */
function ImportPanel({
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
  return (
    <div
      {...(alert === true ? { role: 'alert' } : {})}
      className={cn(
        'mt-4 rounded-xl border p-5',
        tone === 'applied' ? 'border-primary-border bg-primary-surface' : 'border-border-strong bg-surface-2',
      )}
    >
      <h4 className="text-base font-semibold">{title}</h4>
      <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      {children}
    </div>
  );
}
