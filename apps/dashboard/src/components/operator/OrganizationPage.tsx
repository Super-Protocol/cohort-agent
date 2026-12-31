'use client';

import { useId } from 'react';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import type { Identity, OrganizationState } from '@/lib/operator';
import { may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action } from './Action';
import { ApplyPanel } from './ApplyPanel';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { RoleBadge } from './SignedInAs';

/**
 * The organization itself: its name, its people, its identity provider, its key.
 *
 * Two things on this page are deliberately **not** editable, and saying so is the
 * design:
 *
 * - **Roles are granted in the identity provider, not here.** A console that
 *   offered a role dropdown would be a console claiming an authority the token it
 *   was handed does not give it. So the list is what the node was told, with the
 *   sentence that says where it is changed.
 * - **The signing key cannot be exported, viewed or uploaded.** It is generated
 *   inside the perimeter and stays there; what this page shows is its digest and
 *   when it came into use. Rotation is an action, not an upload.
 */
/** The officer's recovery path after a version move or a wiped volume (ADR-010 §3.7). */
export type ImportStage = 'idle' | 'verifying' | 'refused' | 'imported';

export function OrganizationPage({
  identity,
  organization,
  importStage = 'idle',
  importedVersion,
  settingStage = 'idle',
}: {
  identity: Identity;
  organization: OrganizationState;
  importStage?: ImportStage;
  /** The version the archive's newest generation was applied here as. */
  importedVersion?: string;
  /**
   * Which officer setting is being changed, if any — the organization's name or
   * its identity provider (ADR-010 §1.3, §5.4). Same panel as a boundary
   * change, because it is the same act on different signed state.
   */
  settingStage?: 'idle' | 'name' | 'provider';
}) {
  const officer = may(identity.role, 'settings');
  const settingField = useId();

  return (
    <ConsoleMain>
      <PageHead title={operator.organization.title} lede={operator.organization.lede} />

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.organization.name}>
        <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.organization.name}</p>
        <p className="mt-2 text-xl font-semibold">{organization.name}</p>
        <p className="mt-1.5 max-w-[72ch] text-sm text-muted-foreground">{operator.organization.nameNote}</p>
        {may(identity.role, 'organization') ? (
          <Action className="mt-4">{operator.organization.changeAction}</Action>
        ) : null}
      </section>

      <div className="grid grid-cols-2 gap-5 *:min-w-0">
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.organization.people}>
          <h2 className="text-xl leading-tight font-semibold">{operator.organization.people}</h2>
          <ul className="mt-4 grid gap-2.5">
            {organization.people.map((person) => (
              <li key={person.name} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-medium">{person.name}</span>
                <RoleBadge role={person.role} />
              </li>
            ))}
          </ul>
          <p className="mt-4 max-w-[72ch] text-sm text-muted-foreground">
            {fill(operator.organization.peopleNote, { provider: organization.provider.name })}
          </p>
        </section>

        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.organization.idp}>
          <h2 className="text-xl leading-tight font-semibold">{operator.organization.idp}</h2>
          <dl className="mt-4 grid gap-3">
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {operator.organization.issuer}
              </dt>
              <dd className="mt-1 font-mono text-sm break-all">{organization.provider.issuer}</dd>
            </div>
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {operator.organization.clientId}
              </dt>
              <dd className="mt-1 font-mono text-sm">{organization.provider.clientId}</dd>
            </div>
          </dl>
          {may(identity.role, 'identityProvider') ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Action>{operator.organization.changeAction}</Action>
              <Action>{operator.organization.test}</Action>
            </div>
          ) : null}
        </section>
      </div>

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.organization.key}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl leading-tight font-semibold">{operator.organization.key}</h2>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {operator.organization.keyNote}
            </p>
            <dl className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
              <div className="flex items-center gap-2.5">
                <dt className="text-muted-foreground">{operator.organization.key}</dt>
                <dd>
                  <Identifier value={organization.key.digest} kind="digest" size="sm" />
                </dd>
              </div>
              <div className="flex items-center gap-2.5">
                <dt className="text-muted-foreground">{operator.organization.keyCreated}</dt>
                <dd className="font-medium">{organization.key.since}</dd>
              </div>
            </dl>
          </div>
          {officer ? <Action tone="undo">{operator.organization.rotate}</Action> : null}
        </div>
        {officer ? (
          <p className="mt-4 max-w-[72ch] text-sm text-muted-foreground">{operator.organization.rotateNote}</p>
        ) : null}
      </section>

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.organization.exports}>
        <h2 className="text-xl leading-tight font-semibold">{operator.organization.exports}</h2>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Action>{operator.organization.exportSet}</Action>
          <Action>{operator.organization.exportReceipts}</Action>
        </div>
        <p className="mt-3 max-w-[72ch] text-sm text-muted-foreground">{operator.organization.exportNote}</p>

        {officer ? (
          <div className="mt-6 border-t border-border pt-5">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.organization.import}</p>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {operator.organization.importNote}
            </p>

            {importStage === 'refused' ? (
              <div className="mt-4 rounded-xl border border-blocked-border bg-blocked-surface p-4">
                <p className="text-sm font-semibold text-blocked">{operator.organization.importRefused}</p>
                <p className="mt-1.5 max-w-[72ch] text-sm text-muted-foreground">
                  {operator.organization.importRefusedNote}
                </p>
              </div>
            ) : null}

            {importStage === 'imported' ? (
              <div className="mt-4 rounded-xl border border-admitted-border bg-admitted-surface p-4">
                <p className="text-sm font-semibold text-admitted">{operator.organization.importDone}</p>
                <p className="mt-1.5 max-w-[72ch] text-sm text-muted-foreground">
                  {fill(operator.organization.importDoneNote, { version: importedVersion ?? '' })}
                </p>
              </div>
            ) : null}

            <Action
              tone="signing"
              className="mt-4"
              disabled={importStage === 'verifying'}
              aria-busy={importStage === 'verifying' || undefined}
            >
              {importStage === 'verifying' ? operator.organization.importVerifying : operator.organization.import}
            </Action>
          </div>
        ) : null}
      </section>

      {settingStage === 'idle' ? null : (
        <ApplyPanel
          identity={identity}
          title={settingStage === 'name' ? operator.organization.changeName : operator.organization.changeProvider}
          note={
            settingStage === 'name' ? operator.organization.changeNameNote : operator.organization.changeProviderNote
          }
          impact={settingStage === 'name' ? operator.organization.nameImpact : operator.organization.providerImpact}
          action={operator.organization.changeAction}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={settingField} className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {settingStage === 'name' ? operator.organization.name : operator.organization.issuer}
            </label>
            <input
              id={settingField}
              type="text"
              readOnly
              defaultValue={settingStage === 'name' ? organization.name : organization.provider.issuer}
              className="h-11 max-w-[60ch] rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
          </div>
        </ApplyPanel>
      )}

      {officer ? null : <ElsewhereNote title={operator.organization.title} note={operator.organization.settingsNote} />}
    </ConsoleMain>
  );
}
