import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import {
  type EditableBy,
  type Identity,
  may,
  mayChange,
  type OrganizationState,
  type Role,
  stepUpNeeded,
} from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink, Confirm, RoleNote, SigningNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import {
  Field,
  ReadOnlyDeployment,
  ReasonField,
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
  exportState,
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
  onDownload,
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
  /** Where each of the two downloads is — being produced, or refused (SUP-1447). */
  exportState?: ExportState;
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
  /** One of the two downloads, pressed. Absent in a story, where this is a frame. */
  onDownload?: (which: DownloadName) => void;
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
              {...(exportState === undefined ? {} : { exportState })}
              {...(onDownload === undefined ? {} : { onDownload })}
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
      <ReasonField
        id="rotate-reason"
        {...(reason === undefined ? {} : { reason })}
        {...(onReason === undefined ? {} : { onReason })}
      />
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
 * ## A download that brings no file back says so, where it used to say nothing
 *
 * Both downloads were an `<a href download>` and nothing else until SUP-1447: the
 * browser followed the link, and on any answer that was not 200 it followed it
 * into nothing — the screen stayed where it was, no file and no message. The
 * relay had the node's refusal all along and nothing in a `download` navigation
 * comes back to React to read it. The click is now taken over and the bytes
 * fetched, with the anchor left in place so a page whose script never ran is the
 * download it always was; {@link DownloadRefusalPanel} is what the fetch bought.
 *
 * ## The import is the widest write here, and three panels are not the node's
 *
 * Every refusal the *node* produces is read the same way — one function over the
 * same `WriteRefused` body — and then said in the words of the thing that was
 * refused. An **apply** gets {@link SectionRefusalPanel}, whose uncheckable
 * sentence ends on *"this is the node's own answer"*: true of the 422
 * `field: officer` an archive another officer signed comes back as. A **download**
 * gets {@link DownloadRefusalPanel}, because every branch of the apply panel talks
 * about signing something and a download asks for no signature. And a file this
 * console could not parse gets a panel of its own for the strongest reason of the
 * three: nothing was sent, so attributing this screen's sentence to the node would
 * be the one thing this surface may never do.
 */
/** Which of the two downloads a handler or an answer is about. */
export type DownloadName = 'archive' | 'withPrivateStore';

/**
 * What the node answered one of the two downloads with, where it was not the file
 * (SUP-1447).
 *
 * Three states, which is what a **read** of that route can come back as — the six
 * a settings apply has include a generation that moved, a field of a document and
 * a session's own state, and a download has no generation, sends no document and
 * is not about a session. Which one this is, is decided once, in
 * `console-client.ts`, out of the same `WriteRefused` body every write on this
 * surface is refused with.
 */
export interface DownloadRefusal {
  kind: 'stale-auth' | 'forbidden' | 'unserved';
  /** The node's own sentence, rendered verbatim. */
  reason?: string;
  /** The code the relay answered with. Absent where it did not answer at all. */
  http?: number;
  /** The role the node says this download needs. */
  requiredRole?: Role;
}

/** Where one of the two downloads is. */
export interface DownloadState {
  stage?: 'preparing' | 'refused';
  /** Why no file came back, on `refused`. */
  refusal?: DownloadRefusal;
}

/**
 * The two downloads, each with an answer of its own.
 *
 * Two slots and not one, because they are two files and an officer may be waiting
 * for both: a single slot would move the private store's refusal under the
 * published archive the moment somebody pressed them in that order, which is the
 * one thing a refusal on this card may not do — the two are refused for different
 * reasons and only one of them can be refused for staleness at all.
 */
export interface ExportState {
  archive?: DownloadState;
  withPrivateStore?: DownloadState;
}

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
  exportState,
  importState,
  file,
  signInHref,
  onDownload,
  onChoose,
  onImport,
}: {
  identity: Identity;
  exportHrefs?: { archive: string; withPrivateStore: string };
  exportState?: ExportState;
  importState?: ImportState;
  file?: string;
  signInHref?: string;
  onDownload?: (which: DownloadName) => void;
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
            identity={identity}
            {...(exportHrefs === undefined ? {} : { href: exportHrefs.archive })}
            {...(exportState?.archive === undefined ? {} : { state: exportState.archive })}
            {...(signInHref === undefined ? {} : { signInHref })}
            {...(onDownload === undefined ? {} : { onDownload: () => onDownload('archive') })}
          />
          <Download
            title={copy.exportPrivate}
            note={copy.exportPrivateNote}
            action={copy.exportPrivateAction}
            identity={identity}
            {...(stepUp || exportHrefs === undefined ? {} : { href: exportHrefs.withPrivateStore })}
            {...(stepUp ? { gate: copy.exportPrivateStepUp } : {})}
            {...(exportState?.withPrivateStore === undefined ? {} : { state: exportState.withPrivateStore })}
            {...(signInHref === undefined ? {} : { signInHref })}
            {...(onDownload === undefined ? {} : { onDownload: () => onDownload('withPrivateStore') })}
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

        {stage === 'sending' ? (
          <ArchivePanel className="mt-4" title={copy.importSendingTitle} note={copy.importSendingNote} />
        ) : null}

        {stage === 'imported' && importState?.imported !== undefined ? (
          <ArchivePanel
            className="mt-4"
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
          </ArchivePanel>
        ) : null}

        {stage === 'unreadable' ? (
          <ArchivePanel className="mt-4" title={copy.importUnreadableTitle} note={copy.importUnreadableNote} alert>
            {importState?.unreadable === undefined ? null : (
              <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{importState.unreadable}</p>
            )}
          </ArchivePanel>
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
 * One download: its control, the sentence that stands in front of it, and the
 * answer where no file came back.
 *
 * `gate` is not a disabled button with a reason in a `title`: the private archive
 * behind a stale authentication is a control the node would refuse, and the rule
 * this console has followed since SUP-1344 is that such a control is a sentence.
 *
 * ## The link is still a link, and the click is taken over
 *
 * `href` is the relay route and the anchor is a real one, so a page whose script
 * never ran is the download it always was — the browser follows it and
 * `content-disposition` saves the file. Where the script *did* run, the click is
 * taken over and the bytes are fetched, for the one thing a navigation cannot do:
 * come back (SUP-1447). The published download therefore behaves the same whether
 * or not this component is hydrated, which is the one property of it this change
 * was not allowed to spend.
 *
 * ## One remedy, offered once
 *
 * A `stale-auth` refusal is suppressed where `gate` is up. By then the sentence
 * above this control says why the node asks for a sign-in and the button that
 * fixes it stands at the foot of the card; a third copy of the same remedy,
 * inside the row, would be the card offering it three times. Every other refusal
 * is drawn whatever the gate is doing, because nothing else about it has been
 * said.
 */
function Download({
  title,
  note,
  action,
  identity,
  href,
  gate,
  state,
  signInHref,
  onDownload,
}: {
  title: string;
  note: string;
  action: string;
  identity: Identity;
  href?: string;
  gate?: string;
  state?: DownloadState;
  signInHref?: string;
  onDownload?: () => void;
}) {
  const copy = operator.organization;
  const busy = state?.stage === 'preparing';
  const refusal =
    state?.refusal !== undefined && !(gate !== undefined && state.refusal.kind === 'stale-auth')
      ? state.refusal
      : undefined;

  return (
    <li className="grid gap-4 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-64 flex-1">
          <p className="text-base font-semibold">{title}</p>
          <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
          {gate === undefined ? null : (
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{gate}</p>
          )}
          {/* What the seconds are, on a file the node assembles out of every
              generation. A control that looked unpressed for them is a control
              somebody presses twice. */}
          {busy ? (
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.exportBusyNote}</p>
          ) : null}
        </div>
        {gate === undefined ? (
          href === undefined || onDownload === undefined ? (
            <Action tone="quiet" disabled={busy} aria-busy={busy || undefined}>
              {busy ? copy.exportBusy : action}
            </Action>
          ) : (
            <ActionLink
              href={href}
              download
              tone="quiet"
              aria-busy={busy || undefined}
              aria-disabled={busy || undefined}
              onClick={(event) => {
                /* Always, so a hydrated page never navigates: the fetch is how
                   a refusal gets back into the screen. A page whose script did
                   not run has no handler and follows the href. */
                event.preventDefault();
                if (!busy) onDownload();
              }}
            >
              {busy ? copy.exportBusy : action}
            </ActionLink>
          )
        ) : null}
      </div>
      {refusal === undefined ? null : (
        <DownloadRefusalPanel
          refusal={refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
        />
      )}
    </li>
  );
}

/**
 * Why no file came back, in the shape every answer on this card takes (SUP-1447).
 *
 * ## Its own three sentences, and not {@link SectionRefusalPanel}'s six
 *
 * That panel is this surface's answer to a refused **apply** and every branch of
 * it says so: *The node did not sign it*, *Nothing was applied*, *before this is
 * signed*, *Your officer has not declared this*. Under a refused download each of
 * those is a false sentence, and one of them is false in the direction this
 * surface may never be — it would have the node talking about a signature nobody
 * asked it for. So the words are a read's words and the **taxonomy** is the
 * shared thing: the same `WriteRefused` body, read once in `console-client.ts`,
 * by the same function that tells a 403 `role` from a 403 `stale-auth` for every
 * write here.
 *
 * ## The answer that came instead, printed
 *
 * `unserved` is the one SUP-1445 was measured as and this issue exists for. The
 * node's own sentence goes in verbatim for the reason the uncheckable panel's
 * does, and the status code goes with it because the next thing an officer does
 * with a 500 is tell whoever runs the node which one it was — *Internal server
 * error* alone is a sentence nobody can act on.
 *
 * The code is **the relay's answer and not always the node's**, which is why the
 * eyebrow reads *the answer* rather than *the node answered* (CTO review). Two of
 * the three shapes it takes are the node's code relayed whole; the third is the
 * relay's own 503, which `readArchive` returns when it could not reach the node
 * at all, and it arrives with no sentence because there was none to relay. A bare
 * `HTTP 503` under *what came back instead of the file* is the honest rendering
 * of that: the request was answered, and not by the node.
 *
 * Where there is no code there was no answer even from the relay — the `fetch`
 * itself failed, which is this container — and the panel says so rather than
 * putting this screen's silence in the node's mouth.
 */
function DownloadRefusalPanel({
  refusal,
  identity,
  signInHref,
}: {
  refusal: DownloadRefusal;
  identity: Identity;
  /** Where authenticating again happens. Absent in a story, where this is a frame. */
  signInHref?: string;
}) {
  const copy = operator.organization;
  const settings = operator.settings;

  if (refusal.kind === 'stale-auth') {
    return (
      <ArchivePanel level={3} title={copy.exportStaleAuthTitle} note={copy.exportStaleAuthNote} alert>
        {/* The same words the step-up note uses, because it is the same remedy
            and the same ten minutes — a second phrasing of one button is two
            buttons as far as a reader is concerned. */}
        {signInHref === undefined ? (
          <Action tone="signing" className="mt-4">
            {settings.staleAuthAction}
          </Action>
        ) : (
          <ActionLink tone="signing" href={signInHref} className="mt-4">
            {settings.staleAuthAction}
          </ActionLink>
        )}
      </ArchivePanel>
    );
  }

  if (refusal.kind === 'forbidden') {
    return (
      <ArchivePanel
        level={3}
        title={copy.exportForbiddenTitle}
        /* `officer` where the node named no role, which is correct by
           construction rather than by guesswork: the export route is
           `@RequiresRole('officer')` and there is no other role it could be
           asking for. The node does name it — `requiredRole` is on the 403 this
           branch is reached by — so the fallback is for a node that answered
           without one, and naming the route's own decorator is the only honest
           thing to say then (CTO review). */
        note={fill(copy.exportForbiddenNote, {
          required: operator.roles[refusal.requiredRole ?? 'officer'].label.toLowerCase(),
          role: operator.roles[identity.role].label.toLowerCase(),
        })}
        alert
      />
    );
  }

  return (
    <ArchivePanel level={3} title={copy.exportUnservedTitle} note={copy.exportUnservedNote} alert>
      {refusal.http === undefined ? (
        <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{copy.exportUnservedSilent}</p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          <span className="text-eyebrow font-semibold uppercase text-faint-foreground">
            {copy.exportUnservedStatus}
          </span>{' '}
          <span className="font-mono">{`HTTP ${refusal.http}`}</span>
        </p>
      )}
      {refusal.reason === undefined ? null : (
        <p className="mt-3 max-w-[84ch] text-sm leading-relaxed">{refusal.reason}</p>
      )}
    </ArchivePanel>
  );
}

/**
 * One answer about the archive, in the shape every answer on this surface takes.
 *
 * The same panel `SettingsControl` draws and a copy of it rather than a shared
 * one, for the reason it is private there: it is four lines of markup, and the
 * alternative was exporting a layout primitive from a module whose subject is the
 * settings applies.
 *
 * It was `ImportPanel` until SUP-1447 gave the two downloads an answer as well,
 * and it is the same four lines serving both halves of one card rather than a
 * third copy of them. Two props carry what differs: `className` the spacing — the
 * import's answers follow a control and a download's stands in a row that spaces
 * its own children — and `level` the heading, because the two halves sit at
 * different depths. The import's panels are inside the *Import an archive*
 * subsection and are its `h4`; a download's answers to the card itself, which is
 * an `h2`, so an `h4` there is a level skipped and axe says so.
 */
function ArchivePanel({
  title,
  note,
  tone,
  alert,
  level = 4,
  className,
  children,
}: {
  title: string;
  note: string;
  tone?: 'applied';
  alert?: boolean;
  /** Which heading this panel's title is, by what it is a panel inside of. */
  level?: 3 | 4;
  className?: string;
  children?: React.ReactNode;
}) {
  const Heading = level === 3 ? 'h3' : 'h4';
  return (
    <div
      {...(alert === true ? { role: 'alert' } : {})}
      className={cn(
        'rounded-xl border p-5',
        tone === 'applied' ? 'border-primary-border bg-primary-surface' : 'border-border-strong bg-surface-2',
        className,
      )}
    >
      <Heading className="text-base font-semibold">{title}</Heading>
      <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      {children}
    </div>
  );
}
