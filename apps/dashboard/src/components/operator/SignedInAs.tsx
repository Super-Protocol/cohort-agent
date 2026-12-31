import { cva } from 'class-variance-authority';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { Identity, Role } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { StandardChip } from './StandardChip';

/**
 * Who is signed in, and what that lets them do — the one thing every screen of
 * this console gains over the read-only one.
 *
 * It is in the header of the Session Room and Receipts too (SUP-1377 deliverable
 * 2), because those screens are behind the same door and a person who cannot see
 * which door they came through cannot tell why a control is missing.
 *
 * The role is a word, not a colour: three roles in three tints is a legend a
 * reader has to learn, and the word fits in the space the tint would have taken.
 */
const pill = cva('inline-flex h-6 items-center rounded-full border px-2 text-xs font-semibold', {
  variants: {
    role: {
      officer: 'border-primary-border bg-primary-surface text-primary',
      operator: 'border-border-strong bg-surface-2 text-foreground',
      viewer: 'border-border bg-surface-2 text-muted-foreground',
    },
  },
  defaultVariants: { role: 'viewer' },
});

export function RoleBadge({ role, className }: { role: Role; className?: string }) {
  return <span className={cn(pill({ role }), className)}>{operator.roles[role].label}</span>;
}

export function SignedInAs({ identity, className }: { identity: Identity; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <div className="min-w-0 text-right">
        <p className="truncate text-sm font-semibold">{identity.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {fill(operator.header.via, { provider: identity.provider })}
        </p>
      </div>
      <RoleBadge role={identity.role} />
      {/* The token this person is signed in with is the OAuth 2.1 one; the
          node's own SPIFFE identity is on the deployment card, because that is
          what it identifies (CTO asked for both on this block; they name two
          different subjects, so they sit on the two different things). */}
      <StandardChip id="oauth21" />
    </div>
  );
}
