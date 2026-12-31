import { Identifier } from '@/components/primitives/Identifier';
import { FourChecks } from '@/components/room/FourChecks';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { type ApprovedPeer, checksOfEvidence, type Identity, may, type PeerEvidence } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { CHECK_ORDER } from '@/lib/room';
import { Action, Confirm, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { SessionBanner } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * Who may ask this organization anything — **applied**, not proposed.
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
 * by itself and are answered here. The third — *is this the version we approved* —
 * is this organization's own decision and is what the button underneath is for.
 * The fourth happens between two enclaves at the handshake and cannot happen on a
 * console at all.
 *
 * Both of those stay `pending`, never green. The design's existing rule is that a
 * check which never ran is neutral and never red; the rule this screen adds is
 * that it is never green either, because a fetch that drew four passes would be
 * claiming the handshake's result before the handshake.
 *
 * ## What this console cannot do
 *
 * It cannot pin a cloud root (ADR-010 item 6). Pinning one is a decision taken
 * outside, with the command-line tool, with the collateral cached at pin time,
 * and it arrives here as a document the officer signed. So a host whose evidence
 * chains to a root nobody pinned is **not** approvable, the screen says why, and
 * the import is beside it rather than a hidden prerequisite somebody discovers
 * from a refusal.
 */
export type PeersStage = 'list' | 'fetching' | 'fetched' | 'fetchFailed' | 'approving' | 'revoking' | 'importing';

export function PeersPage({
  identity,
  approved,
  evidence,
  revoking,
  stage = 'list',
  hostname,
  boundaryHref,
}: {
  identity: Identity;
  /** The applied approvals: what this organization has approved. */
  approved: readonly ApprovedPeer[];
  /** What the node fetched, for the stages that have it. */
  evidence?: PeerEvidence;
  /** Which approval the confirmation is about, for `revoking`. */
  revoking?: ApprovedPeer;
  stage?: PeersStage;
  /** The hostname in the field, for `fetching` and `fetchFailed`. */
  hostname?: string;
  boundaryHref?: string;
}) {
  const officer = may(identity.role, 'peers.apply');
  const copy = operator.peers;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede} />

      {officer ? null : <RoleNote note={copy.addNote} role={identity.role} />}

      {officer ? (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.add}>
          <h2 className="text-xl leading-tight font-semibold">{copy.add}</h2>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="min-w-72 flex-1">
              <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="peer-hostname">
                {copy.hostname}
              </label>
              <input
                id="peer-hostname"
                type="text"
                spellCheck={false}
                defaultValue={hostname}
                placeholder={copy.hostnamePlaceholder}
                className="mt-2 block h-9 w-full rounded-[0.5625rem] border border-border bg-surface-2 px-3 font-mono text-sm text-foreground placeholder:text-faint-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
            </div>
            <Action tone="quiet" disabled={stage === 'fetching'} aria-busy={stage === 'fetching' || undefined}>
              {stage === 'fetching' ? fill(copy.fetching, { hostname: hostname ?? '' }) : copy.fetch}
            </Action>
          </div>
          <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.fetchingNote}</p>
        </section>
      ) : null}

      {stage === 'fetchFailed' ? (
        <section role="alert" className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
          <h2 className="text-base font-semibold">{copy.fetchFailed}</h2>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.fetchFailedNote}</p>
        </section>
      ) : null}

      {(stage === 'fetched' || stage === 'approving') && evidence !== undefined ? (
        <EvidenceCard evidence={evidence} approving={stage === 'approving'} />
      ) : null}

      {stage === 'importing' ? <ImportRoot /> : null}

      {stage === 'revoking' && revoking !== undefined ? (
        <Confirm
          title={fill(copy.revokeTitle, { name: revoking.name })}
          note={copy.revokeNote}
          confirm={copy.revokeConfirm}
          confirmNote={copy.revokeConfirmNote}
          cancel={copy.revokeCancel}
        />
      ) : null}

      <ApprovedTable approved={approved} officer={officer} />

      <div className="grid grid-cols-2 gap-5 *:min-w-0">
        <div className="rounded-xl border border-border bg-surface-1 p-4">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.importTitle}</p>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>
          {officer ? (
            <Action tone="quiet" className="mt-3">
              {copy.importAction}
            </Action>
          ) : null}
        </div>
        {boundaryHref === undefined ? null : (
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.meaningHash}</p>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{product.console.meaningHashNote}</p>
          </div>
        )}
      </div>
    </ConsoleMain>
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
function EvidenceCard({ evidence, approving }: { evidence: PeerEvidence; approving: boolean }) {
  const copy = operator.peers;
  const checks = checksOfEvidence(evidence);

  return (
    <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.evidenceTitle}>
      <h2 className="text-xl leading-tight font-semibold">
        {fill(copy.evidenceTitle, { hostname: evidence.hostname })}
      </h2>

      <dl className="mt-5 grid grid-cols-3 gap-5 *:min-w-0">
        <Fact label={copy.identity}>{evidence.name}</Fact>
        <Fact label={copy.cloud}>{evidence.cloud}</Fact>
        <Fact label={copy.version}>
          <Identifier value={evidence.versionDigest} kind="digest" size="sm" />
        </Fact>
        <Fact label={copy.boundaryHash}>
          <Identifier value={evidence.boundaryHash} kind="policyHash" size="sm" />
        </Fact>
        {/* A label with no value under it is a hole, and this was one: when the
            root *was* pinned the card drew `CHAINS TO A ROOT WE PINNED` and
            nothing at all. The fact a reader needs is **which** root, because
            that is the thing somebody pinned out of band and the thing an
            auditor asks about. */}
        <Fact label={evidence.rootPinned ? copy.rootPinned : copy.rootMissing} className="col-span-2">
          {evidence.rootPinned ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>{evidence.rootName ?? '—'}</span>
              {evidence.rootKid === undefined ? null : (
                <Identifier value={evidence.rootKid} kind="policyHash" size="sm" tone="muted" />
              )}
              {evidence.rootPinnedAt === undefined ? null : (
                <span className="text-xs text-muted-foreground">
                  {fill(copy.rootPinnedAt, { when: evidence.rootPinnedAt })}
                </span>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">{copy.rootMissingNote}</span>
          )}
        </Fact>
      </dl>

      <div className="mt-5 border-t border-border pt-5">
        <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>{copy.answeredNow}</span>
          {/* The attestation this evidence was checked under. On the strip,
              because the strip is the thing it is about. */}
          <StandardChip id="rats" />
        </p>
        <FourChecks states={checks} className="mt-3" />
        {/* A word under each of the two bars a fetch cannot fill.
            The paragraph below has always explained them, but a reader giving
            this card ten seconds sees two full bars and two empty ones and reads
            *two of four failed*. The sub-labels are what turn "not passed" into
            "not yet", and they are aligned to the strip's own four columns so
            each one sits under the bar it belongs to. */}
        <ul className="@max-[17rem]/checks:grid-cols-2 mt-1.5 grid grid-cols-4 gap-x-2.5 gap-y-1">
          {[undefined, undefined, copy.decidedByYou, copy.decidedLater].map((label, index) => (
            <li key={CHECK_ORDER[index] ?? index} className="truncate text-[0.6875rem] leading-4 text-faint-foreground">
              {label ?? ''}
            </li>
          ))}
        </ul>
        <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.decidedLaterNote}</p>
      </div>

      {evidence.rootPinned ? (
        <div className="mt-5 border-t border-border pt-5">
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.approveTitle}</p>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.approveNote}</p>
          <Action tone="signing" className="mt-4" disabled={approving} aria-busy={approving || undefined}>
            {approving ? copy.approving : copy.approve}
          </Action>
        </div>
      ) : null}
    </section>
  );
}

function Fact({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</dt>
      <dd className="mt-1.5 truncate text-sm">{children}</dd>
    </div>
  );
}

/** What this organization has approved, which is the page's headline claim. */
function ApprovedTable({ approved, officer }: { approved: readonly ApprovedPeer[]; officer: boolean }) {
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
    <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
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
              <th scope="row" className="px-4 py-3 text-left font-medium whitespace-nowrap">
                {peer.name}
              </th>
              {/* A hostname is the trust domain, so it is shown in full and
                  never shortened (`docs/visual-language.md`). */}
              <td className="px-4 py-3 font-mono text-xs break-all text-muted-foreground">{peer.hostname}</td>
              <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{peer.cloud}</td>
              <td className="px-4 py-3">
                <Identifier value={peer.versionDigest} kind="digest" size="sm" />
              </td>
              <td className="px-4 py-3">
                <span className="block text-muted-foreground">
                  {fill(copy.approvedBy, { when: peer.approvedWhen, who: peer.approvedBy })}
                </span>
                {officer ? (
                  <Action tone="undo" className="mt-2">
                    {copy.revoke}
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

/** The pinned-root document, as the command-line tool produced it. */
function ImportRoot() {
  const copy = operator.peers;
  return (
    <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={copy.importTitle}>
      <h2 className="text-xl leading-tight font-semibold">{copy.importTitle}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.importNote}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Action tone="quiet">{copy.importAction}</Action>
        <span className="text-sm text-muted-foreground">{copy.importNoFile}</span>
        <Action tone="signing">{copy.importSubmit}</Action>
      </div>
    </section>
  );
}
