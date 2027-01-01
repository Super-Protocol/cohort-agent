import { Identifier } from '@/components/primitives/Identifier';
import { FourChecks } from '@/components/room/FourChecks';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import {
  type ApprovedPeer,
  checksOfEvidence,
  closesLine,
  type Identity,
  may,
  type PeerEvidence,
  stepUpNeeded,
  type TrustGeneration,
} from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, Confirm, RoleNote, SigningNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { ReadOnlyDeployment, ReasonField, type SectionRefusal, SectionRefusalPanel } from './SettingsControl';
import { SessionBanner, StepUpNote } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * Who may ask this organization anything — **applied**, not proposed (ADR-010
 * §4.4, SUP-1381 for the node and SUP-1419 for this screen).
 *
 * The headline is the claim: *What this organization has approved*. Every row is
 * a host, a cloud and a version digest in the applied trust the node signed
 * (`trust/<generation>.json`), and a peer running anything else stops at the
 * third check before the boundary is ever consulted.
 *
 * ## The flow, and the two checks it cannot answer
 *
 * A person types a hostname; the node fetches that host's evidence over a pinned
 * channel and reports what it verified. Two of the four checks are about the host
 * by itself and are answered there. The third — *is this the version we approved*
 * — is this organization's own decision and is what the button underneath is for.
 * The fourth happens between two enclaves at the handshake and cannot happen on a
 * console at all.
 *
 * Both of those stay `pending`, never green. The design's existing rule is that a
 * check which never ran is neutral and never red; the rule this screen adds is
 * that it is never green either, because a fetch that drew four passes would be
 * claiming the handshake's result before the handshake. **And none of the four is
 * computed here**: they are the node's own verdicts, carried through with the
 * reason behind any failure, because a strip this screen recomputed could colour
 * a different check than the node refused at (`checksOfEvidence`).
 *
 * ## What this console cannot do
 *
 * It cannot pin a cloud root (ADR-010 item 6). Pinning one is a decision taken
 * outside, with the command-line tool, against a live control plane, and it
 * arrives here as the document that run wrote. So a host whose evidence chains to
 * a root nobody pinned is **not** approvable, the screen says why, and the import
 * is beside it rather than a hidden prerequisite somebody discovers from a
 * refusal.
 *
 * ## Every control is drawn from `whoami` and the served document
 *
 * SUP-1405's rule, and this screen follows it twice over: whether a control
 * exists is `may(role, 'peers.apply')` against the role the **node** reported,
 * and whether it applies anything at all is `editable` off
 * `GET /internal/console/peers`. A deployment whose pack names no identity
 * provider keeps no state for a change to be recorded in, and says so once at the
 * top rather than drawing a form the node answers 404 to.
 *
 * This component holds no state: every draft, every refusal and every stage is a
 * prop, and {@link LivePeers} is the conversation behind it.
 */
export function PeersPage({
  identity,
  approved,
  generation,
  editable = true,
  history = [],
  hostname = '',
  inspectCloud = '',
  inspectBuild = '',
  inspecting = false,
  evidence,
  inspectRefusal,
  listingVersion = '',
  organization = '',
  displayName = '',
  apply = {},
  revoking,
  revoke = {},
  importOpen = false,
  importFile,
  importRoot,
  importing = false,
  importState = {},
  signInHref,
  onHostname,
  onInspectCloud,
  onInspectBuild,
  onInspect,
  onListingVersion,
  onOrganization,
  onDisplayName,
  onApplyReason,
  onApprove,
  onRevoke,
  onRevokeReason,
  onConfirmRevoke,
  onCancelRevoke,
  onOpenImport,
  onChooseFile,
  onImportReason,
  onImport,
  onReload,
}: {
  identity: Identity;
  /** Every peer of the trust in force, with what is approved for each. */
  approved: readonly ApprovedPeer[];
  /** The applied trust generation this screen was drawn against. */
  generation: number;
  /** `editable` off the served document: `false` applies nothing, at any role. */
  editable?: boolean;
  /** The trust chain, newest first. */
  history?: readonly TrustGeneration[];
  /* The inspection. */
  hostname?: string;
  inspectCloud?: string;
  inspectBuild?: string;
  inspecting?: boolean;
  /** What the node reported, once it has. */
  evidence?: PeerEvidence;
  /** How the inspection itself was refused — a role, a step-up, an unreachable node. */
  inspectRefusal?: SectionRefusal;
  /* The approval the card offers. */
  listingVersion?: string;
  organization?: string;
  displayName?: string;
  apply?: PeersFlow;
  /* The revocation. */
  revoking?: { peer: ApprovedPeer; digest: string };
  revoke?: PeersFlow;
  /* The pinned root. */
  importOpen?: boolean;
  importFile?: { name: string; size: string };
  /** What the chosen document says it is, read in the browser and sent unread. */
  importRoot?: { name: string; cloud: string; pinnedBy: string; pinnedAt: string };
  importing?: boolean;
  importState?: PeersFlow & { cloud?: string };
  /** Where authenticating again happens. Absent in a story, where this is a frame. */
  signInHref?: string;
  onHostname?: (value: string) => void;
  onInspectCloud?: (value: string) => void;
  onInspectBuild?: (value: string) => void;
  onInspect?: () => void;
  onListingVersion?: (value: string) => void;
  onOrganization?: (value: string) => void;
  onDisplayName?: (value: string) => void;
  onApplyReason?: (text: string) => void;
  onApprove?: () => void;
  onRevoke?: (peer: ApprovedPeer, digest: string) => void;
  onRevokeReason?: (text: string) => void;
  onConfirmRevoke?: () => void;
  onCancelRevoke?: () => void;
  onOpenImport?: () => void;
  onChooseFile?: (file: File) => void;
  onImportReason?: (text: string) => void;
  onImport?: () => void;
  onReload?: () => void;
}) {
  const copy = operator.peers;
  const officer = may(identity.role, 'peers.apply');
  /* The step-up is asked before the draft rather than after it, for the reason
     `SettingsControl` asks it there: the node re-checks `auth_time` on every
     officer write (`@RequiresRole('officer', { fresh: true })`), and a console
     that let an officer compose a whole approval and meet the refusal at the one
     moment it costs the most would be choosing the worst place to ask. */
  const stepUp = officer && editable && stepUpNeeded(identity, 'peers.apply');
  /** Who may ask a host what it is: `peers/inspect` is an officer's **read**. */
  const inspecting_ = officer && editable;
  /** Who may change who may ask: an officer's write, with the step-up on it. */
  const writable = inspecting_ && !stepUp;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      <PageHead title={copy.title} lede={copy.lede} />

      {editable ? null : <ReadOnlyDeployment />}
      {officer || !editable ? null : <RoleNote note={copy.addNote} role={identity.role} />}

      {inspecting_ ? (
        <InspectForm
          hostname={hostname}
          cloud={inspectCloud}
          build={inspectBuild}
          inspecting={inspecting}
          {...(onHostname === undefined ? {} : { onHostname })}
          {...(onInspectCloud === undefined ? {} : { onCloud: onInspectCloud })}
          {...(onInspectBuild === undefined ? {} : { onBuild: onInspectBuild })}
          {...(onInspect === undefined ? {} : { onInspect })}
        />
      ) : null}

      {/* After the inspect form rather than before it, for two reasons that agree:
          an inspection is still open to this officer and the panel is about the
          writes that are not, and the panel's heading is an `h3` that needs the
          form's `h2` in front of it (ADR-010 §6, SUP-1405's placement rule). */}
      {stepUp ? <StepUpNote identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} /> : null}

      {/* An inspection the node refused is not the same thing as a host that did
          not answer, and only one of them is about the person: a 403 naming the
          role, a step-up, or a node that did not answer at all are the states
          every other write on this surface draws, in the same words. */}
      {inspectRefusal === undefined ? null : (
        <SectionRefusalPanel
          refusal={inspectRefusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
          {...(onReload === undefined ? {} : { onReload })}
        />
      )}

      {/* What the node answered an apply with, at page level and **not** inside
          the card or the confirmation it came from. Applying clears the draft —
          the card's version is now a row of the table and the confirmation's
          approval is gone — so a panel nested in either would unmount at the one
          moment it has something to say. That is how the first build of this
          screen applied a generation and showed nothing for it. */}
      <Answer
        state={apply}
        identity={identity}
        {...(signInHref === undefined ? {} : { signInHref })}
        {...(onReload === undefined ? {} : { onReload })}
      />
      <Answer
        state={revoke}
        identity={identity}
        {...(signInHref === undefined ? {} : { signInHref })}
        {...(onReload === undefined ? {} : { onReload })}
      />

      {evidence === undefined ? null : (
        <EvidenceCard
          evidence={evidence}
          officer={writable}
          listingVersion={listingVersion}
          organization={organization}
          displayName={displayName}
          apply={apply}
          {...(onListingVersion === undefined ? {} : { onListingVersion })}
          {...(onOrganization === undefined ? {} : { onOrganization })}
          {...(onDisplayName === undefined ? {} : { onDisplayName })}
          {...(onApplyReason === undefined ? {} : { onReason: onApplyReason })}
          {...(onApprove === undefined ? {} : { onApprove })}
        />
      )}

      {revoking === undefined ? null : (
        <RevokeConfirmation
          peer={revoking.peer}
          digest={revoking.digest}
          state={revoke}
          {...(onRevokeReason === undefined ? {} : { onReason: onRevokeReason })}
          {...(onConfirmRevoke === undefined ? {} : { onConfirm: onConfirmRevoke })}
          {...(onCancelRevoke === undefined ? {} : { onCancel: onCancelRevoke })}
        />
      )}

      <ApprovedTable
        approved={approved}
        officer={writable}
        {...(onRevoke === undefined ? {} : { onRevoke })}
        {...(onHostname === undefined ? {} : { onInspectPeer: onHostname })}
      />

      <ImportRoot
        open={importOpen}
        officer={writable}
        identity={identity}
        importing={importing}
        state={importState}
        {...(importFile === undefined ? {} : { file: importFile })}
        {...(importRoot === undefined ? {} : { root: importRoot })}
        {...(signInHref === undefined ? {} : { signInHref })}
        {...(onOpenImport === undefined ? {} : { onOpen: onOpenImport })}
        {...(onChooseFile === undefined ? {} : { onChoose: onChooseFile })}
        {...(onImportReason === undefined ? {} : { onReason: onImportReason })}
        {...(onImport === undefined ? {} : { onImport })}
        {...(onReload === undefined ? {} : { onReload })}
      />

      <TrustHistory history={history} generation={generation} />
    </ConsoleMain>
  );
}

/**
 * One flow's state: what the node answered, and the reason the officer gave.
 *
 * The same five answers a settings apply has, because the node refuses this
 * surface the same five ways — which is why {@link SectionRefusalPanel} draws
 * them and `SectionState` is the shape (`SettingsControl.tsx`).
 */
export interface PeersFlow {
  stage?: 'read' | 'signing' | 'signed' | 'refused';
  refusal?: SectionRefusal;
  reason?: string;
  /** The generation this apply produced, on `signed`. */
  generation?: number;
  receiptSpanId?: string;
}

/**
 * Asking a host what it is. Nothing here applies anything.
 *
 * Drawn for an officer whose authentication has aged past the step-up as well,
 * and that is the node's own split: `peers/inspect` is
 * `@RequiresRole('officer')` **without** `fresh`, because an inspection
 * authorizes nothing and a step-up in front of a question would be a step-up in
 * front of reading (ADR-010 §4.4). The first build of this screen hid the form
 * behind the same flag as the applies and took that read away.
 */
function InspectForm({
  hostname,
  cloud,
  build,
  inspecting,
  onHostname,
  onCloud,
  onBuild,
  onInspect,
}: {
  hostname: string;
  cloud: string;
  build: string;
  inspecting: boolean;
  onHostname?: (value: string) => void;
  onCloud?: (value: string) => void;
  onBuild?: (value: string) => void;
  onInspect?: () => void;
}) {
  const copy = operator.peers;
  return (
    <section className="@container rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.add}>
      <h2 className="text-xl leading-tight font-semibold">{copy.add}</h2>
      {/* The threshold is a container query and not a viewport one, because this
          column is 256px narrower inside the console's nav than it is in a story
          (`OrganizationPage`'s note). */}
      <div className="@min-[48rem]:grid-cols-[2fr_1fr_1fr] mt-4 grid grid-cols-1 gap-4">
        <Text
          id="peer-hostname"
          label={copy.hostname}
          value={hostname}
          placeholder={copy.hostnamePlaceholder}
          {...(onHostname === undefined ? {} : { onChange: onHostname })}
        />
        <Text
          id="peer-cloud"
          label={copy.inspectCloud}
          value={cloud}
          {...(onCloud === undefined ? {} : { onChange: onCloud })}
        />
        <Text
          id="peer-cloud-build"
          label={copy.inspectBuild}
          value={build}
          {...(onBuild === undefined ? {} : { onChange: onBuild })}
        />
      </div>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.inspectCloudNote}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Action
          tone="quiet"
          disabled={hostname.trim() === '' || inspecting}
          aria-busy={inspecting || undefined}
          {...(onInspect === undefined ? {} : { onClick: onInspect })}
        >
          {inspecting ? fill(copy.fetching, { hostname }) : copy.fetch}
        </Action>
        {hostname.trim() === '' ? <span className="text-sm text-muted-foreground">{copy.hostnameMissing}</span> : null}
      </div>
      <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.fetchingNote}</p>
    </section>
  );
}

/**
 * What a host said about itself, in the vocabulary the Session Room already uses.
 *
 * The four checks are the same four, drawn by the same component, with the same
 * names — *Fresh proof · Genuine confidential hardware · Approved version · Both
 * rules agree* — because a person who learned them watching a session should not
 * meet four different words for them the first time they approve somebody.
 */
function EvidenceCard({
  evidence,
  officer,
  listingVersion,
  organization,
  displayName,
  apply,
  onListingVersion,
  onOrganization,
  onDisplayName,
  onReason,
  onApprove,
}: {
  evidence: PeerEvidence;
  officer: boolean;
  listingVersion: string;
  organization: string;
  displayName: string;
  apply: PeersFlow;
  onListingVersion?: (value: string) => void;
  onOrganization?: (value: string) => void;
  onDisplayName?: (value: string) => void;
  onReason?: (text: string) => void;
  onApprove?: () => void;
}) {
  const copy = operator.peers;
  const checks = checksOfEvidence(evidence);
  /* Adding and approving travel in one request, so the form asks for the two
     fields an `add` needs only where the host is not a peer yet (§4a item 4). */
  const adding = !evidence.approved;
  const missing = adding && (organization.trim() === '' || displayName.trim() === '');
  const approvable = evidence.root === 'pinned' && evidence.observedDigest !== undefined;

  return (
    <section
      className="@container rounded-xl border border-border bg-surface-1 p-6"
      /* The filled sentence and not the template: a region named
         `What {hostname} says it is` is a landmark a screen-reader user hears a
         placeholder in, and two inspections would share one name. */
      aria-label={fill(copy.evidenceTitle, { hostname: evidence.hostname })}
    >
      <h2 className="text-xl leading-tight font-semibold">
        {fill(copy.evidenceTitle, { hostname: evidence.hostname })}
      </h2>

      <dl className="@min-[36rem]:grid-cols-2 @min-[60rem]:grid-cols-3 mt-5 grid grid-cols-1 gap-5 *:min-w-0">
        <Fact label={copy.cloud}>{evidence.cloud ?? '—'}</Fact>
        <Fact label={copy.build}>{evidence.cloudBuild ?? '—'}</Fact>
        <Fact label={copy.version}>
          {evidence.observedDigest === undefined ? (
            '—'
          ) : (
            <Identifier value={evidence.observedDigest} kind="digest" size="sm" />
          )}
        </Fact>
        {evidence.listingVersion === undefined ? null : (
          <Fact label={copy.listingVersion}>{evidence.listingVersion}</Fact>
        )}
        {evidence.tlsFingerprint === undefined ? null : (
          <Fact label={copy.channel}>
            <Identifier value={evidence.tlsFingerprint} kind="fingerprint" size="sm" tone="muted" />
          </Fact>
        )}
        {evidence.bundleIssuedAt === undefined ? null : <Fact label={copy.published}>{evidence.bundleIssuedAt}</Fact>}
        {evidence.hardwareBound === undefined ? null : (
          <Fact label={copy.hardwareBound}>
            {evidence.hardwareBound ? copy.hardwareBoundYes : copy.hardwareBoundNo}
          </Fact>
        )}
        {/* A label with no value under it is a hole, and this was one: when the
            root *was* pinned the card drew `CHAINS TO A ROOT WE PINNED` and
            nothing at all. The fact a reader needs is **which** root, because
            that is the thing somebody pinned out of band and the thing an
            auditor asks about. */}
        {/* Three answers and not two. A root the node did not name is either
            "we have not pinned this one" — which the import below answers — or a
            verification that stopped before it reached the root at all, which
            this card knows nothing about and therefore says nothing about. */}
        {evidence.root === 'unknown' ? null : (
          <Fact label={evidence.root === 'pinned' ? copy.rootPinned : copy.rootMissing} className="col-span-full">
            {evidence.root === 'pinned' ? (
              <span className="flex flex-wrap items-center gap-2">
                <span>{evidence.rootName ?? '—'}</span>
                {evidence.rootFingerprint === undefined ? null : (
                  <Identifier value={evidence.rootFingerprint} kind="fingerprint" size="sm" tone="muted" />
                )}
              </span>
            ) : (
              <span className="text-muted-foreground">{copy.rootMissingNote}</span>
            )}
          </Fact>
        )}
      </dl>

      <div className="mt-5 border-t border-border pt-5">
        <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>{copy.answeredNow}</span>
          {/* The attestation this evidence was checked under. On the strip,
              because the strip is the thing it is about. */}
          <StandardChip id="rats" />
        </p>
        {/* A word under each of the two bars a fetch cannot fill, inside the
            strip's own grid so it folds with the bars rather than beside them. */}
        <FourChecks
          states={checks}
          notes={{ digest: copy.decidedByYou, boundary: copy.decidedLater }}
          className="mt-3"
        />
        <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.decidedLaterNote}</p>
        <CheckDetails evidence={evidence} />
      </div>

      <IdentityKeys evidence={evidence} />

      {approvable ? (
        <div className="mt-5 border-t border-border pt-5">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
            {adding ? copy.addTitle : copy.approveTitle}
          </p>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
            {adding ? copy.addNote2 : copy.approveNote}
          </p>
          {officer ? (
            <div className="mt-4 grid gap-4">
              <div className="@min-[48rem]:grid-cols-3 grid grid-cols-1 gap-4">
                <Text
                  id="approve-listing-version"
                  label={copy.approveAsLabel}
                  value={listingVersion}
                  note={copy.approveAsNote}
                  {...(onListingVersion === undefined ? {} : { onChange: onListingVersion })}
                />
                {adding ? (
                  <>
                    <Text
                      id="add-organization"
                      label={copy.addOrganization}
                      value={organization}
                      note={copy.addOrganizationNote}
                      {...(onOrganization === undefined ? {} : { onChange: onOrganization })}
                    />
                    <Text
                      id="add-display-name"
                      label={copy.addDisplayName}
                      value={displayName}
                      {...(onDisplayName === undefined ? {} : { onChange: onDisplayName })}
                    />
                  </>
                ) : null}
              </div>
              <ReasonField
                id="approve-reason"
                reason={apply.reason}
                {...(onReason === undefined ? {} : { onReason })}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Action
                  tone="signing"
                  disabled={
                    apply.stage === 'signing' ||
                    listingVersion.trim() === '' ||
                    (apply.reason ?? '').trim() === '' ||
                    missing
                  }
                  aria-busy={apply.stage === 'signing' || undefined}
                  {...(onApprove === undefined ? {} : { onClick: onApprove })}
                >
                  {apply.stage === 'signing' ? copy.approving : adding ? copy.addAndApprove : copy.approve}
                </Action>
              </div>
              <SigningNote>{operator.settings.applyNote}</SigningNote>
              {listingVersion.trim() === '' ? (
                <p className="max-w-[72ch] text-sm text-muted-foreground">{copy.approveAsMissing}</p>
              ) : null}
              {missing ? <p className="max-w-[72ch] text-sm text-muted-foreground">{copy.addFieldsMissing}</p> : null}
              {(apply.reason ?? '').trim() === '' ? (
                <p className="max-w-[72ch] text-sm text-muted-foreground">{operator.settings.reasonMissing}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The node's own sentence behind each check it refused at.
 *
 * Verbatim, under the strip, because a red bar says *which* check failed and only
 * the node can say why: `evidence.untrusted-root` and
 * `evidence.signer-not-hardware-bound` are both a red `chain`, and they are a
 * different next step for whoever is reading.
 */
function CheckDetails({ evidence }: { evidence: PeerEvidence }) {
  const copy = operator.peers;
  const lines = Object.values(evidence.details).filter((detail) => detail !== undefined);
  if (lines.length === 0 && evidence.refusal === undefined) return null;
  return (
    <div className="mt-4 rounded-lg border border-border-strong bg-surface-2 p-4">
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.checkRefused}</p>
      {lines.map((detail) => (
        <p key={detail} className="mt-2 max-w-[84ch] text-sm leading-relaxed">
          {detail}
        </p>
      ))}
      {evidence.refusal === undefined ? null : (
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed">{evidence.refusal.detail}</p>
      )}
    </div>
  );
}

/** What the host published about itself, which is its own document and not the cloud's. */
function IdentityKeys({ evidence }: { evidence: PeerEvidence }) {
  const copy = operator.peers;
  return (
    <div className="mt-5 border-t border-border pt-5">
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.identity}</p>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.identityNote}</p>
      {evidence.spiffeId === undefined ? null : <p className="mt-3 font-mono text-sm break-all">{evidence.spiffeId}</p>}
      {evidence.keys.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">{copy.identityMissing}</p>
      ) : (
        <dl className="@min-[36rem]:grid-cols-2 mt-3 grid grid-cols-1 gap-3 *:min-w-0">
          {evidence.keys.map((key) => (
            <div key={`${key.use}-${key.kid}`} className="min-w-0">
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.keyUse[key.use]}</dt>
              <dd className="mt-1 font-mono text-xs break-all text-muted-foreground">{key.kid}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/**
 * Revoking one version of one peer: the sentence, the reason, and the answer.
 *
 * What it closes comes first and is counted by the node (`open` on the served
 * peer), because the confirmation an officer reads says "this closes two
 * agreements and stops one run" and the number has to come from the very store
 * the revoke will empty.
 */
function RevokeConfirmation({
  peer,
  digest,
  state,
  onReason,
  onConfirm,
  onCancel,
}: {
  peer: ApprovedPeer;
  digest: string;
  state: PeersFlow;
  onReason?: (text: string) => void;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  const copy = operator.peers;
  return (
    <div className="grid gap-4">
      {/* Above the confirmation, where the key rotation puts it and for the same
          reason: the node records a reason with every generation it signs and
          refuses one without it, so a field under the control would be a control
          that refuses and a field nobody looked at. */}
      <ReasonField id="revoke-reason" reason={state.reason} {...(onReason === undefined ? {} : { onReason })} />
      <Confirm
        title={fill(copy.revokeTitle, { digest: digest.slice(0, 12), name: peer.name })}
        impact={closesLine(peer.open, copy.revokeCloses, copy.revokeClosesNothing, { name: peer.name })}
        note={copy.revokeNote}
        confirm={copy.revokeConfirm}
        confirmNote={copy.revokeConfirmNote}
        cancel={copy.revokeCancel}
        busy={state.stage === 'signing'}
        busyLabel={copy.revoking}
        confirmDisabled={(state.reason ?? '').trim() === ''}
        {...(onConfirm === undefined ? {} : { onConfirm })}
        {...(onCancel === undefined ? {} : { onCancel })}
      />
      {(state.reason ?? '').trim() === '' ? (
        <p className="max-w-[72ch] text-sm text-muted-foreground">{operator.settings.reasonMissing}</p>
      ) : null}
    </div>
  );
}

/** What this organization has approved, which is the page's headline claim. */
function ApprovedTable({
  approved,
  officer,
  onRevoke,
  onInspectPeer,
}: {
  approved: readonly ApprovedPeer[];
  officer: boolean;
  onRevoke?: (peer: ApprovedPeer, digest: string) => void;
  /** Typing a peer's hostname into the inspect field, which is what "Inspect" does. */
  onInspectPeer?: (hostname: string) => void;
}) {
  const copy = operator.peers;
  if (approved.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
        <p className="text-base font-semibold">{copy.empty}</p>
        <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.emptyNote}</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface-1">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
            <th className="px-4 py-3 text-left font-semibold">{copy.columns.organization}</th>
            <th className="px-4 py-3 text-left font-semibold">{copy.columns.hostname}</th>
            <th className="px-4 py-3 text-left font-semibold">{copy.columns.cloud}</th>
            <th className="px-4 py-3 text-left font-semibold">{copy.columns.version}</th>
            <th className="px-4 py-3 text-left font-semibold">{copy.columns.approved}</th>
          </tr>
        </thead>
        <tbody>
          {approved.map((peer) => (
            <tr key={peer.hostname} className="border-t border-border align-top">
              <th scope="row" className="px-4 py-3 text-left font-medium">
                <span className="block whitespace-nowrap">{peer.name}</span>
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  {peer.source === 'pack' ? copy.sourcePack : copy.sourceApplied}
                </span>
              </th>
              {/* A hostname is the trust domain, so it is shown in full and
                  never shortened (`docs/visual-language.md`). */}
              <td className="px-4 py-3 font-mono text-xs break-all text-muted-foreground">{peer.hostname}</td>
              <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                <span className="block">{peer.cloud}</span>
                <span className="mt-1 block text-xs">{peer.cloudBuild}</span>
              </td>
              <td className="px-4 py-3">
                {peer.versions.length === 0 ? (
                  <>
                    <span className="block font-semibold">{copy.notApproved}</span>
                    <span className="mt-1 block max-w-72 text-xs leading-relaxed text-muted-foreground">
                      {copy.notApprovedNote}
                    </span>
                  </>
                ) : (
                  <ul className="grid gap-2">
                    {peer.versions.map((digest) => (
                      <li key={digest} className="flex flex-wrap items-center gap-2">
                        <Identifier value={digest} kind="digest" size="sm" />
                        {officer ? (
                          <Action
                            tone="undo"
                            {...(onRevoke === undefined ? {} : { onClick: () => onRevoke(peer, digest) })}
                          >
                            {copy.revoke}
                          </Action>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                {peer.observedDigest === undefined ? null : (
                  <span className="mt-2 block text-xs text-muted-foreground">
                    {fill(copy.observed, { digest: peer.observedDigest.slice(0, 12) })}
                  </span>
                )}
              </td>
              <td className="px-4 py-3">
                <span className="block text-muted-foreground">
                  {peer.approvedWhen === undefined || peer.approvedBy === undefined
                    ? copy.approvedUnknown
                    : fill(copy.approvedBy, { when: peer.approvedWhen, who: peer.approvedBy })}
                </span>
                {officer && onInspectPeer !== undefined ? (
                  <Action tone="quiet" className="mt-2" onClick={() => onInspectPeer(peer.hostname)}>
                    {copy.inspect}
                  </Action>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The pinned-root document, as the command-line tool produced it.
 *
 * A file input and nothing else: the console reads the document only far enough
 * to say which root and which cloud it claims to be, and sends it to the node
 * unchanged. Everything that decides whether it may be pinned — the shape, the
 * fingerprint against the certificate, the pin-time verdict — is the node's, and a
 * browser-side opinion in front of it would be a second answer to a question the
 * enclave is the only one that may answer (ADR-010 §4.4).
 */
function ImportRoot({
  open,
  officer,
  identity,
  importing,
  state,
  file,
  root,
  signInHref,
  onOpen,
  onChoose,
  onReason,
  onImport,
  onReload,
}: {
  open: boolean;
  officer: boolean;
  identity: Identity;
  importing: boolean;
  state: PeersFlow & { cloud?: string };
  file?: { name: string; size: string };
  root?: { name: string; cloud: string; pinnedBy: string; pinnedAt: string };
  signInHref?: string;
  onOpen?: () => void;
  onChoose?: (file: File) => void;
  onReason?: (text: string) => void;
  onImport?: () => void;
  onReload?: () => void;
}) {
  const copy = operator.peers;
  return (
    <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.importTitle}>
      <h2 className="text-xl leading-tight font-semibold">{copy.importTitle}</h2>
      <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>

      {officer && !open ? (
        <Action tone="quiet" className="mt-4" {...(onOpen === undefined ? {} : { onClick: onOpen })}>
          {copy.importAction}
        </Action>
      ) : null}

      {officer && open ? (
        <div className="mt-4 grid gap-4">
          <div>
            <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="root-document">
              {copy.importAction}
            </label>
            <input
              id="root-document"
              type="file"
              accept="application/json,.json"
              className="mt-2 block w-full max-w-[72ch] text-sm text-muted-foreground file:mr-3 file:h-9 file:rounded-[0.5625rem] file:border file:border-border-strong file:bg-surface-2 file:px-3.5 file:text-sm file:font-semibold file:text-foreground"
              onChange={
                onChoose === undefined
                  ? undefined
                  : (event) => {
                      const chosen = event.target.files?.[0];
                      if (chosen !== undefined) onChoose(chosen);
                    }
              }
            />
            <p className="mt-2 text-sm text-muted-foreground">
              {file === undefined ? copy.importNoFile : fill(copy.importChosen, file)}
            </p>
          </div>

          {root === undefined ? null : (
            <div className="rounded-lg border border-border-strong bg-surface-2 p-4">
              <p className="max-w-[84ch] text-sm leading-relaxed">
                {fill(copy.importSummary, {
                  name: root.name,
                  cloud: root.cloud,
                  who: root.pinnedBy,
                  when: root.pinnedAt,
                })}
              </p>
              <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.importVerifiedBy}</p>
            </div>
          )}

          <ReasonField id="import-reason" reason={state.reason} {...(onReason === undefined ? {} : { onReason })} />
          <div className="flex flex-wrap items-center gap-3">
            <Action
              tone="signing"
              disabled={file === undefined || root === undefined || importing || (state.reason ?? '').trim() === ''}
              aria-busy={importing || undefined}
              {...(onImport === undefined ? {} : { onClick: onImport })}
            >
              {importing ? copy.importing : copy.importSubmit}
            </Action>
          </div>
          {file !== undefined && root === undefined ? (
            <p role="alert" className="max-w-[72ch] text-sm">
              {copy.importUnreadable}
            </p>
          ) : null}
        </div>
      ) : null}

      {state.stage === 'signed' ? (
        <div className="mt-4 rounded-lg border border-primary-border bg-primary-surface p-4">
          <p className="max-w-[84ch] text-sm leading-relaxed">
            {fill(copy.importDone, { generation: state.generation ?? 0, cloud: state.cloud ?? '' })}
          </p>
          {state.receiptSpanId === undefined ? null : (
            <p className="mt-2 font-mono text-sm break-all">
              {fill(operator.settings.receipt, { span: state.receiptSpanId })}
            </p>
          )}
        </div>
      ) : null}

      {state.stage === 'refused' && state.refusal !== undefined ? (
        <SectionRefusalPanel
          refusal={state.refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
          {...(onReload === undefined ? {} : { onReload })}
        />
      ) : null}
    </section>
  );
}

/**
 * Every change to who may ask, from this node's own signed records.
 *
 * The other half of "applied, not proposed": a console that can change the trust
 * has to show every change it made, from the records an auditor would read. The
 * column that makes it worth having is *what changed*, which is why it is a table
 * and not a list of sentences.
 */
function TrustHistory({ history, generation }: { history: readonly TrustGeneration[]; generation: number }) {
  const copy = operator.peers;
  return (
    <section aria-label={copy.historyTitle} className="grid gap-3">
      <div>
        <h2 className="text-xl leading-tight font-semibold">{copy.historyTitle}</h2>
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.historyNote}</p>
      </div>
      {history.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{copy.historyEmpty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.historyEmptyNote}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface-1">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                <th className="px-4 py-3 text-left font-semibold">{copy.historyColumns.generation}</th>
                <th className="px-4 py-3 text-left font-semibold">{copy.historyColumns.when}</th>
                <th className="px-4 py-3 text-left font-semibold">{copy.historyColumns.who}</th>
                <th className="px-4 py-3 text-left font-semibold">{copy.historyColumns.moved}</th>
                <th className="px-4 py-3 text-left font-semibold">{copy.historyColumns.hash}</th>
              </tr>
            </thead>
            <tbody>
              {history.map((entry) => (
                <tr key={entry.generation} className="border-t border-border align-top">
                  <th scope="row" className="px-4 py-3 text-left font-medium whitespace-nowrap tabular-nums">
                    {entry.generation}
                    {entry.generation === generation ? (
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">
                        {copy.historyCurrent}
                      </span>
                    ) : null}
                  </th>
                  <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{entry.when}</td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {entry.anchored === true ? copy.historyAnchored : (entry.who ?? '—')}
                  </td>
                  <td className="px-4 py-3">
                    <span className="block">{entry.moved}</span>
                    {entry.reason === undefined ? null : (
                      <span className="mt-1 block max-w-96 text-xs leading-relaxed text-muted-foreground">
                        {entry.reason}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Identifier value={entry.hash} kind="policyHash" size="sm" tone="muted" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * Whatever the node answered an apply with, in the words every other write on
 * this surface uses.
 *
 * `SectionRefusalPanel` and the applied panel are the settings screens', and they
 * are reused rather than re-drawn for the reason the copy is shared: a 409 on the
 * peers screen and a 409 on the boundary screen are the same fact about the same
 * counter, and two renderings of it would be two readings of it.
 */
function Answer({
  state,
  identity,
  signInHref,
  onReload,
}: {
  state: PeersFlow;
  identity: Identity;
  signInHref?: string;
  onReload?: () => void;
}) {
  const copy = operator.settings;
  if (state.stage === 'signing') {
    return (
      <div className="mt-4 rounded-lg border border-border-strong bg-surface-2 p-4">
        <h3 className="text-base font-semibold">{copy.signingTitle}</h3>
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.signingNote}</p>
      </div>
    );
  }
  if (state.stage === 'signed') {
    return (
      <div className="mt-4 rounded-lg border border-primary-border bg-primary-surface p-4">
        <h3 className="text-base font-semibold">{copy.doneTitle}</h3>
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">
          {fill(copy.doneNote, { generation: state.generation ?? 0 })}
        </p>
        {state.receiptSpanId === undefined ? null : (
          <>
            <p className="mt-3 font-mono text-sm break-all">{fill(copy.receipt, { span: state.receiptSpanId })}</p>
            <p className="mt-1.5 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.receiptNote}</p>
          </>
        )}
      </div>
    );
  }
  if (state.stage === 'refused' && state.refusal !== undefined) {
    return (
      <div className="mt-4">
        <SectionRefusalPanel
          refusal={state.refusal}
          identity={identity}
          {...(signInHref === undefined ? {} : { signInHref })}
          {...(onReload === undefined ? {} : { onReload })}
        />
      </div>
    );
  }
  return null;
}

function Fact({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</dt>
      <dd className="mt-1.5 text-sm">{children}</dd>
    </div>
  );
}

/** One text field of this screen, in the shape `SettingsControl.Field` gives one. */
function Text({
  id,
  label,
  value,
  placeholder,
  note,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  note?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <div className="min-w-0">
      <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        spellCheck={false}
        value={value}
        {...(placeholder === undefined ? {} : { placeholder })}
        readOnly={onChange === undefined}
        onChange={onChange === undefined ? undefined : (event) => onChange(event.target.value)}
        className="mt-2 block h-9 w-full rounded-[0.5625rem] border border-border bg-surface-2 px-3 font-mono text-sm text-foreground placeholder:text-faint-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      {note === undefined ? null : (
        <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      )}
    </div>
  );
}
