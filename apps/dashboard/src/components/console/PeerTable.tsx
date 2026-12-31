import { Identifier } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { PeerRow } from '@/lib/product/compose';

/**
 * Who may ask this organization anything, and the version it approved for each.
 *
 * One row per peer **in the officer-signed pack** — not per peer this node has
 * spoken to — because the question the page answers is who *may* ask
 * (`GET /internal/console/peers`, SUP-1313). What the session added is this
 * node's own observation and is absent until it has one: a peer with no handshake
 * yet shows its approved version and no decision.
 *
 * The version column is the fact that produces a BLOCKED: a peer whose running
 * version is not one the officer approved is named here before a session ever
 * stops at the third check.
 */
export function PeerTable({
  peers,
  id,
  className,
}: {
  peers: readonly PeerRow[];
  /**
   * The anchor this table can be linked to, where the page gives it one.
   *
   * The Overview's `IETF RATS` row is labelled *Peers* and opens this console,
   * which lands on the boundary with the peer table below the fold: a link whose
   * label names something the reader then has to look for is a label that is not
   * quite true (Design Engineer, 2026-12-31). The id is the page's to choose —
   * this component does not know it is the only peer table on it — and
   * `scroll-mt-6` is here rather than on the caller because the thing that must
   * not land flush against the top of the scroll pane is this heading.
   */
  id?: string;
  className?: string;
}) {
  return (
    <section {...(id === undefined ? {} : { id })} className={cn('grid scroll-mt-6 gap-2', className)}>
      <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.peersTitle}</h2>
      <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.organization}</th>
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.request}</th>
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.version}</th>
              <th className="px-4 py-3 text-left font-semibold">{product.console.peerColumns.decision}</th>
            </tr>
          </thead>
          <tbody>
            {peers.map((peer) => (
              <tr key={peer.name} className="border-t border-border">
                <th scope="row" className="px-4 py-3 text-left font-medium">
                  {peer.name}
                </th>
                <td className="px-4 py-3 text-muted-foreground">{peer.request ?? '—'}</td>
                <td className="px-4 py-3">
                  {peer.digest ? (
                    <Identifier
                      value={peer.digest}
                      kind="digest"
                      size="sm"
                      tone={peer.mismatch ? 'blocked' : 'neutral'}
                    />
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  {peer.outcome ? (
                    <OutcomeBadge outcome={peer.outcome} />
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
