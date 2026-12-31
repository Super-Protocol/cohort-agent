import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Identity, may, type OrganizationState } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink, Confirm, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { RoleBadge, SessionBanner } from './SignedInAs';

/**
 * The organization itself: who runs it, under which identity provider, with which
 * key it signs, and what survives a restart.
 *
 * ## Roles are reported here and granted elsewhere
 *
 * The people list is **informational** and the page says so in those words
 * (ADR-010 §5.4): authority comes from the role claim on the token at the pointer
 * the signed pack names, and from nothing on this screen. Granting the officer
 * role is the organization's own identity governance, which happens in the
 * provider's admin console — so that is a link out, not a form here. A console
 * that drew an editable role list would be claiming to decide something it only
 * reports.
 *
 * ## Why the recovery story is a paragraph on the screen
 *
 * It is the one question an operator asks about an application that holds signed
 * state — *what happens when the host reboots* — and an answer they have to go
 * and find in a runbook is an answer they will assume. So it is on the page, in
 * one paragraph, and it names the three facts that matter: the state is sealed
 * and verified back on every start, a host operator can destroy it but cannot
 * rewrite it, and a re-signed pack is the way back in when everything else is
 * gone.
 */
export type OrganizationStage = 'read' | 'rotating' | 'importing' | 'importRefused';

export function OrganizationPage({
  identity,
  organization,
  stage = 'read',
}: {
  identity: Identity;
  organization: OrganizationState;
  stage?: OrganizationStage;
}) {
  const officer = may(identity.role, 'organization');
  const canRotate = may(identity.role, 'keys.rotate');
  const canExportState = may(identity.role, 'export.state');
  const canExportReceipts = may(identity.role, 'export.receipts');
  const copy = operator.organization;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede} />

      {officer ? null : <RoleNote note={operator.boundary.editNote} role={identity.role} />}

      {/* Two columns on a desk, one on a laptop.
          Six cards in one column put the key, the exports and "what survives a
          restart" below the fold at 1920 — and the recovery paragraph is the one
          thing on this page an operator comes looking for (CTO, SUP-1389
          review). The threshold is a container query rather than a viewport one
          because this column is 256px narrower inside the console's nav than it
          is in a story, and 88rem is the width that folds to one column at 1440
          in both. */}
      <div className="@container">
        <div className="@min-[88rem]:grid-cols-2 grid grid-cols-1 items-start gap-6">
          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.name}>
            <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.name}</h2>
            {officer ? (
              <div className="mt-2.5 flex flex-wrap items-end gap-3">
                <div className="min-w-64 flex-1">
                  <label className="sr-only" htmlFor="organization-name">
                    {copy.name}
                  </label>
                  <input
                    id="organization-name"
                    type="text"
                    defaultValue={organization.displayName}
                    className="block h-9 w-full rounded-[0.5625rem] border border-border bg-surface-2 px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                </div>
                <Action tone="signing">{copy.saveName}</Action>
              </div>
            ) : (
              <p className="mt-2 text-base font-semibold">{organization.displayName}</p>
            )}
            <p className="mt-2 text-sm text-muted-foreground">{copy.nameNote}</p>
          </section>

          {/* Second, not last. It is the first question an operator asks about
              an application that holds signed state, and at the bottom of a
              six-card column it sat below the fold at 1920 — an answer somebody
              has to scroll for is an answer they will assume (CTO review). */}
          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.recoveryTitle}>
            <h2 className="text-xl leading-tight font-semibold">{copy.recoveryTitle}</h2>
            <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.recoveryNote}</p>
            <p className="mt-3 text-sm tabular-nums text-muted-foreground">
              {fill(operator.boundary.generation, { generation: organization.generation })}
            </p>
          </section>

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.idp}>
            <h2 className="text-xl leading-tight font-semibold">{copy.idp}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.idpNote}</p>

            <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
              <Fact label={copy.issuer}>
                <span className="font-mono text-sm break-all">{organization.provider.issuer}</span>
              </Fact>
              <Fact label={copy.clientId}>
                <span className="font-mono text-sm break-all">{organization.provider.clientId}</span>
              </Fact>
              <Fact label={copy.roleClaim}>
                <span className="font-mono text-sm break-all">{organization.provider.roleClaim}</span>
              </Fact>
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
            </dl>

            {officer ? (
              <Action tone="signing" className="mt-5">
                {copy.saveIdp}
              </Action>
            ) : null}
          </section>

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.people}>
            <h2 className="text-xl leading-tight font-semibold">{copy.people}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {fill(copy.peopleNote, { provider: organization.provider.name })}
            </p>
            <ul className="mt-4 grid gap-2">
              {organization.people.map((person) => (
                <li key={`${person.name}-${person.role}`} className="flex flex-wrap items-center gap-2.5 text-sm">
                  <span className="font-medium">{person.name}</span>
                  <RoleBadge role={person.role} />
                </li>
              ))}
            </ul>
            <div className="mt-4 border-t border-border pt-4">
              <p className="max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.peopleAdminNote}</p>
              {organization.provider.adminHref === undefined ? null : (
                <ActionLink href={organization.provider.adminHref} tone="quiet" className="mt-3">
                  {fill(copy.peopleAdmin, { provider: organization.provider.name })}
                </ActionLink>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.key}>
            <h2 className="text-xl leading-tight font-semibold">{copy.key}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.keyNote}</p>

            <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
              <Fact label={copy.keyKid}>
                <Identifier value={organization.key.kid} kind="policyHash" size="sm" />
              </Fact>
              <Fact label={copy.keySince}>
                <span className="text-sm">{organization.key.since}</span>
              </Fact>
              {organization.retiredKeys.length === 0 ? null : (
                <Fact label={copy.retired} className="col-span-2">
                  <ul className="flex flex-wrap gap-2">
                    {organization.retiredKeys.map((key) => (
                      <li key={key.kid} className="flex items-center gap-2">
                        <Identifier value={key.kid} kind="policyHash" size="sm" tone="muted" />
                        <span className="text-xs text-muted-foreground">{key.retired}</span>
                      </li>
                    ))}
                  </ul>
                  <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                    {copy.retiredNote}
                  </span>
                </Fact>
              )}
            </dl>

            {canRotate ? (
              <Action tone="undo" className="mt-5">
                {copy.rotate}
              </Action>
            ) : null}
            {stage === 'rotating' ? (
              <Confirm
                className="mt-4"
                title={copy.rotateTitle}
                note={copy.rotateNote}
                confirm={copy.rotateConfirm}
                cancel={copy.rotateCancel}
              />
            ) : null}
          </section>

          <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.exports}>
            <h2 className="text-xl leading-tight font-semibold">{copy.exports}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.exportsNote}</p>

            <ul className="mt-5 grid gap-4">
              <Export
                title={copy.exportSet}
                note={copy.exportSetNote}
                action={canExportState ? copy.exportSet : undefined}
              />
              <Export
                title={copy.exportReceipts}
                note={copy.exportReceiptsNote}
                action={canExportReceipts ? copy.exportReceipts : undefined}
              />
              <Export
                title={copy.exportState}
                note={copy.exportStateNote}
                action={canExportState ? copy.exportState : undefined}
                roleNote={canExportState ? undefined : copy.exportStateRole}
                role={identity.role}
              />
            </ul>

            <div className="mt-5 border-t border-border pt-5">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.importTitle}</p>
              <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>
              {may(identity.role, 'import.set') ? (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Action tone="quiet">{copy.importAction}</Action>
                  <Action
                    tone="signing"
                    disabled={stage === 'importing'}
                    aria-busy={stage === 'importing' || undefined}
                  >
                    {copy.importSubmit}
                  </Action>
                </div>
              ) : null}
              {stage === 'importRefused' ? (
                <p role="alert" className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
                  {copy.importRefused}
                </p>
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </ConsoleMain>
  );
}

function Fact({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</dt>
      <dd className="mt-1.5 min-w-0 text-sm">{children}</dd>
    </div>
  );
}

/** One export, with its control or the sentence that says whose it is. */
function Export({
  title,
  note,
  action,
  roleNote,
  role,
}: {
  title: string;
  note: string;
  action?: string;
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
      {action === undefined ? null : <Action tone="quiet">{action}</Action>}
    </li>
  );
}
