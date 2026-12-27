import { Identifier } from '@/components/primitives/Identifier';
import { Eyebrow } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { DigestDiffLine } from '@/lib/session';

/**
 * The BLOCKED detail. Two things have to land in one look: the digest the peer
 * serves is not the digest the officer approved, and the difference behind it is
 * one line of code.
 *
 * The diff is optional, and the panel is complete without it. A node cannot diff
 * two images, so the changed line comes from the listing metadata or not at all —
 * the digest mismatch is the part that is verifiable either way, and inventing a
 * diff to fill the space would be the one thing this screen must not do.
 *
 * `0 bytes of payload` is the exact claim ADR-008 allows: the handshake metadata
 * did cross, and the hint says which fields, so the screen cannot be read as
 * saying nothing at all was exchanged.
 */
export function DigestDiffPanel({
  observed,
  approved,
  diff,
  className,
}: {
  observed: string;
  approved: string;
  diff?: DigestDiffLine;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-4 rounded-md border border-blocked-border bg-surface-1 p-4', className)}>
      <div className="flex flex-col gap-2">
        <Eyebrow>{copy.outcome.blocked.diffLabel}</Eyebrow>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
          <dt className="font-mono text-xs text-muted-foreground">approved</dt>
          <dd className="min-w-0">
            <Identifier value={approved} kind="digest" tone="muted" size="sm" className="px-0" />
          </dd>
          <dt className="font-mono text-xs text-blocked">observed</dt>
          <dd className="min-w-0">
            <Identifier value={observed} kind="digest" tone="blocked" size="sm" />
          </dd>
        </dl>
      </div>

      {diff ? (
        <div className="flex flex-col gap-1.5 border-t border-border pt-3">
          <p className="font-mono text-xs break-all text-muted-foreground">{`${diff.file}:${diff.line}`}</p>
          <pre className="rounded-sm bg-surface-2 p-3 text-xs leading-relaxed">
            <code className="block break-words whitespace-pre-wrap">
              <span className="block text-blocked">{`- ${diff.removed}`}</span>
              <span className="block text-admitted">{`+ ${diff.added}`}</span>
            </code>
          </pre>
        </div>
      ) : (
        <p className="border-t border-border pt-3 text-xs leading-relaxed text-pretty text-muted-foreground">
          {copy.outcome.blocked.diffUnavailable}
        </p>
      )}

      <div className="flex flex-col gap-1 border-t border-border pt-3">
        <p className="text-2xl leading-tight font-semibold tabular-nums text-blocked">
          {copy.outcome.blocked.payloadLabel}
        </p>
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{copy.outcome.blocked.payloadHint}</p>
      </div>
    </div>
  );
}
