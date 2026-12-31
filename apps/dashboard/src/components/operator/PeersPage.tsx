'use client';

import { useId } from 'react';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier } from '@/components/primitives/Identifier';
import { FourChecks } from '@/components/room/FourChecks';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { ApprovedPeer, Identity, Impact, PeerEvidence } from '@/lib/operator';
import { checksOfEvidence, may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action } from './Action';
import { ApplyPanel, impactSentence } from './ApplyPanel';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { StandardChip } from './StandardChip';

/**
 * Adding a peer, which is the flow where the product's honesty rule bites.
 *
 * A fetch is a public request to a host's well-known endpoint. It answers what
 * the host says it is — whether its proof is fresh, whether the hardware is
 * genuine, which version it runs, what its boundary hashes to — and it cannot
 * answer the other two of the four checks:
 *
 * - **Approved version** is this organization's own decision, and the person is
 *   looking at this card in order to take it. It is not passed; it is the reason
 *   the screen is open.
 * - **Both rules agree** happens between two enclaves at a handshake. No fetch
 *   decides it, and a console that drew it green here would be drawing a result
 *   nobody has computed.
 *
 * So the card shows four checks with two of them unanswered and a sentence
 * naming which two and why (`checksOfEvidence`, with its own test). The design's
 * old rule was that a check which never ran is never red; this screen adds the
 * other half — it is never green either.
 */
export type PeerStage = 'idle' | 'fetching' | 'evidence' | 'failed' | 'approving' | 'approved' | 'revoking';

export function PeersPage({
  identity,
  peers,
  hostname,
  evidence,
  stage = 'idle',
  revoking,
  impact,
}: {
  identity: Identity;
  /** Who may already ask, out of the signed approvals. */
  peers: readonly ApprovedPeer[];
  /** What is typed in the hostname field. */
  hostname?: string;
  /** What came back from the fetch, for the stages that have it. */
  evidence?: PeerEvidence;
  stage?: PeerStage;
  /** The approved peer whose revocation is being confirmed. */
  revoking?: ApprovedPeer;
  /** What this change would close, as the node counts it (ADR-010 §4.2). */
  impact?: Impact;
}) {
  const officer = may(identity.role, 'peers');
  const field = useId();

  return (
    <ConsoleMain>
      <PageHead title={operator.peers.title} lede={operator.peers.lede} />

      {officer ? (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.peers.add}>
          <h2 className="text-xl leading-tight font-semibold">{operator.peers.add}</h2>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="flex min-w-[26rem] flex-1 flex-col gap-1.5">
              <label htmlFor={field} className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {operator.peers.hostname}
              </label>
              <input
                id={field}
                type="text"
                readOnly
                value={hostname ?? ''}
                placeholder={operator.peers.hostnamePlaceholder}
                className="h-11 rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3.5 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
            </div>
            <Action
              tone="signing"
              size="lg"
              disabled={stage === 'fetching'}
              aria-busy={stage === 'fetching' || undefined}
            >
              {stage === 'fetching'
                ? fill(operator.peers.fetching, { hostname: hostname ?? '' })
                : operator.peers.fetch}
            </Action>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">{operator.peers.fetchingNote}</p>
        </section>
      ) : (
        <ElsewhereNote title={operator.peers.add} note={operator.peers.addNoteViewer} />
      )}

      {stage === 'failed' ? (
        <section className="rounded-xl border border-blocked-border bg-blocked-surface p-6">
          <h2 className="text-base font-semibold text-blocked">{operator.peers.fetchFailed}</h2>
          <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{operator.peers.fetchFailedNote}</p>
        </section>
      ) : null}

      {evidence !== undefined && (stage === 'evidence' || stage === 'approving') ? (
        <>
          <EvidenceCard evidence={evidence} />
          {/* The same shape as applying a boundary, because it is the same act:
              a change to signed state, with its consequence first. */}
          <ApplyPanel
            identity={identity}
            title={operator.peers.approveTitle}
            note={fill(operator.peers.approveNote, { name: evidence.name })}
            impact={impactSentence(impact, operator.peers.revokeImpact, operator.peers.approveImpactNone, {
              name: evidence.name,
            })}
            action={operator.peers.approveAction}
            busy={stage === 'approving'}
            busyLabel={operator.peers.approving}
          />
        </>
      ) : null}

      {revoking !== undefined && stage === 'revoking' ? (
        <ApplyPanel
          identity={identity}
          tone="undo"
          title={fill(operator.peers.revokeTitle, { name: revoking.name })}
          note={operator.peers.revokeNote}
          impact={impactSentence(impact, operator.peers.revokeImpact, operator.peers.revokeImpactNone, {
            name: revoking.name,
          })}
          action={operator.peers.revokeAction}
        >
          <dl className="grid grid-cols-3 gap-5 *:min-w-0">
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.console.peerColumns.organization}
              </dt>
              <dd className="mt-1.5 text-sm font-medium">{revoking.name}</dd>
              <dd className="font-mono text-xs text-muted-foreground">{revoking.hostname}</dd>
            </div>
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.peers.cloud}</dt>
              <dd className="mt-1.5 text-sm">{revoking.cloud}</dd>
            </div>
            <div>
              <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.console.peerColumns.version}
              </dt>
              <dd className="mt-1.5">
                <Identifier value={revoking.versionDigest} kind="digest" size="sm" />
              </dd>
            </div>
          </dl>
        </ApplyPanel>
      ) : null}

      <ApprovedPeers peers={peers} officer={officer} />
    </ConsoleMain>
  );
}

/** What a host said about itself, and what approving it would sign. */
function EvidenceCard({ evidence, className }: { evidence: PeerEvidence; className?: string }) {
  const states = checksOfEvidence(evidence);

  return (
    <section
      className={cn('rounded-xl border border-primary-border bg-surface-1 p-6', className)}
      aria-label={fill(operator.peers.evidenceTitle, { hostname: evidence.hostname })}
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-xl leading-tight font-semibold">
            {fill(operator.peers.evidenceTitle, { hostname: evidence.name })}
          </h2>
          <p className="mt-1.5 font-mono text-sm text-muted-foreground">{evidence.hostname}</p>
        </div>
        <span className="shrink-0 rounded-full border border-border-strong bg-surface-2 px-2.5 py-1 text-xs font-semibold text-muted-foreground">
          {operator.peers.notApproved}
        </span>
      </div>

      <dl className="mt-5 grid grid-cols-3 gap-5 *:min-w-0">
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.peers.cloud}</dt>
          <dd className="mt-1.5 text-sm">{evidence.cloud}</dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.peers.version}</dt>
          <dd className="mt-1.5">
            <Identifier value={evidence.versionDigest} kind="digest" size="sm" />
          </dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.peers.boundaryHash}</dt>
          <dd className="mt-1.5">
            <Identifier value={evidence.boundaryHash} kind="policyHash" size="sm" />
          </dd>
        </div>
      </dl>

      <div className="mt-6 grid grid-cols-[minmax(0,26rem)_minmax(0,1fr)] gap-6">
        <div>
          <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
            {product.checks.title}
            {/* The hardware proof is what `IETF RATS` names, and the four checks
                are where a person meets it. */}
            <StandardChip id="rats" />
          </p>
          {/* The two grey bars say what they are waiting for, under the bar
              itself: two green out of four read as "half of it failed" when the
              grey ones are unexplained (CEO, 2026-12-31). */}
          <FourChecks states={states} notes={operator.peers.barNotes} className="mt-3" />
        </div>
        <p className="max-w-[72ch] self-end text-sm leading-relaxed text-muted-foreground">
          {operator.peers.decidedLaterNote}
        </p>
      </div>
    </section>
  );
}

/** Who may ask already, out of the approvals the node is running. */
function ApprovedPeers({ peers, officer }: { peers: readonly ApprovedPeer[]; officer: boolean }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.peersTitle}</h2>
      <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.organization}</th>
              <th className="px-4 py-3 text-left font-semibold">{operator.peers.cloud}</th>
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.version}</th>
              <th className="px-4 py-3 text-left font-semibold">{operator.peers.approved}</th>
              {officer ? <th className="px-4 py-3 text-left font-semibold">{operator.peers.revoke}</th> : null}
            </tr>
          </thead>
          <tbody>
            {peers.map((peer) => (
              <tr key={peer.hostname} className="border-t border-border">
                <th scope="row" className="px-4 py-3 text-left font-medium">
                  {peer.name}
                  <span className="mt-0.5 block font-mono text-xs font-normal text-muted-foreground">
                    {peer.hostname}
                  </span>
                </th>
                <td className="px-4 py-3 text-muted-foreground">{peer.cloud}</td>
                <td className="px-4 py-3">
                  <Identifier value={peer.versionDigest} kind="digest" size="sm" />
                </td>
                <td className="px-4 py-3 text-muted-foreground">
                  {fill(operator.peers.approvedBy, { when: peer.approvedWhen, who: peer.approvedBy })}
                </td>
                {officer ? (
                  <td className="px-4 py-3">
                    <Action tone="undo">{operator.peers.revoke}</Action>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {officer ? <p className="px-1 text-sm text-muted-foreground">{operator.peers.revokeNote}</p> : null}
    </section>
  );
}
