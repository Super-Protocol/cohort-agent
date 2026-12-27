import { Identifier } from '@/components/primitives/Identifier';
import { cn } from '@/lib/cn';

export interface PinnedDigestProps {
  /** Organization display name: `Pharma`, `Clinic`. */
  name: string;
  digest: string;
  /** Shown next to the digest because the digest is keyed by it (architecture section 1). */
  cloudBuild: string;
  className?: string;
}

/**
 * One pinned digest in the header. Two of these are mounted from 0:00 to 1:30 and
 * never change; `verify` re-prints the same two values at the end, which is the
 * promise the first frame makes and the last frame keeps.
 */
export function PinnedDigest({ name, digest, cloudBuild, className }: PinnedDigestProps) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-eyebrow font-medium uppercase text-muted-foreground">{name}</span>
      <div className="flex min-w-0 items-center gap-2">
        <Identifier value={digest} kind="digest" tone="neutral" size="md" />
        <span className="truncate font-mono text-xs text-faint-foreground">{cloudBuild}</span>
      </div>
    </div>
  );
}
