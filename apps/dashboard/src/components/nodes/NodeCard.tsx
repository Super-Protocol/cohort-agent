import { Identifier } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { Eyebrow, Field, Panel, PanelTitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { NodeSummary, Outcome } from '@/lib/session';
import { CedarRuleList } from './CedarRuleList';

function Claim({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        aria-hidden="true"
        className={cn('shrink-0', ok ? 'text-admitted' : 'text-declined')}
      >
        {ok ? (
          <path
            d="M2 6.4l2.6 2.6L10 3.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <path d="M6 1.5l5 9H1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        )}
      </svg>
      <span className={ok ? 'text-muted-foreground' : 'font-medium text-foreground'}>{ok ? yes : no}</span>
    </span>
  );
}

export interface NodeCardProps {
  node: NodeSummary;
  /** Set once this node has been through a handshake with the viewing node. */
  outcome?: Exclude<Outcome, 'ERROR'>;
  /** The card that carries the node's own boundary rules, e.g. the Clinic card. */
  showPolicy?: boolean;
  /** Tighter padding for the side column, where two cards share one 1080 frame. */
  density?: 'comfortable' | 'compact';
  className?: string;
}

/**
 * One deployment, as the screen states it: who, where, which code, and what its
 * boundary allows. Everything here comes from the node's own evidence and pack —
 * the card has no field that a node could not answer for itself.
 */
export function NodeCard({ node, outcome, showPolicy = true, density = 'comfortable', className }: NodeCardProps) {
  return (
    <Panel
      as="article"
      tone={
        outcome === 'BLOCKED'
          ? 'blocked'
          : outcome === 'DECLINED'
            ? 'declined'
            : outcome === 'ADMITTED'
              ? 'admitted'
              : 'neutral'
      }
      density={density}
      className={cn('@container flex min-w-0 flex-col', density === 'compact' ? 'gap-4' : 'gap-5', className)}
    >
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <Eyebrow>{node.role}</Eyebrow>
          <PanelTitle>{node.name}</PanelTitle>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={node.hostname}>
            {node.hostname}
          </p>
        </div>
        {outcome ? <OutcomeBadge outcome={outcome} /> : null}
      </div>

      <div className="grid gap-x-6 gap-y-4 @sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field label={copy.node.digestLabel}>
          <Identifier value={node.evidenceDigest} kind="digest" tone="neutral" />
        </Field>
        <Field label={copy.node.cloudLabel}>
          <span className="font-mono text-sm whitespace-nowrap text-foreground">{node.cloudBuild}</span>
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <Claim ok={node.evidenceFresh} yes={copy.node.evidenceFresh} no={copy.node.evidenceStale} />
        <Claim
          ok={node.signerHardwareBound}
          yes={copy.node.signerHardwareBound}
          no={copy.node.signerNotHardwareBound}
        />
        <Claim ok={node.channelEstablished} yes={copy.node.channelEstablished} no={copy.node.channelPending} />
      </div>

      {showPolicy && node.rules ? (
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <Eyebrow>{copy.node.policyLabel}</Eyebrow>
          <CedarRuleList rules={node.rules} approvedBy={node.policyApprovedBy} policyHash={node.policyHash} />
        </div>
      ) : null}
    </Panel>
  );
}
