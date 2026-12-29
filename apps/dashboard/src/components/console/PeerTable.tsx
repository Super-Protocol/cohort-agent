import { Identifier } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { PeerHandshake } from '@/lib/session';

/**
 * Who may ask this organization anything, and the version it approved for each.
 *
 * One row per peer in the pack, with the decision its last request got. The
 * version column is the fact that produces a BLOCKED: a peer whose running
 * version differs from the approved one is named here before a session ever
 * stops at the third check.
 */
export function PeerTable({
  peers,
  requests,
  className,
}: {
  peers: readonly PeerHandshake[];
  /** What each peer last asked for, keyed by peer name. From the session log. */
  requests: Record<string, string>;
  className?: string;
}) {
  return (
    <section className={cn('grid gap-2', className)}>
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
              <tr key={peer.peer.hostname} className="border-t border-border">
                <th scope="row" className="px-4 py-3 text-left font-medium">
                  {peer.peer.name}
                </th>
                <td className="px-4 py-3 text-muted-foreground">{requests[peer.peer.name] ?? '—'}</td>
                <td className="px-4 py-3">
                  <Identifier
                    value={peer.digestMismatch?.observed ?? peer.peer.evidenceDigest}
                    kind="digest"
                    size="sm"
                    tone={peer.digestMismatch ? 'blocked' : 'neutral'}
                  />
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
