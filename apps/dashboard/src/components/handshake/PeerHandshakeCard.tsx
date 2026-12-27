import { Identifier } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { Eyebrow, Panel, PanelTitle } from '@/components/primitives/Panel';
import { StepRow } from '@/components/primitives/StepRow';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { PeerHandshake } from '@/lib/session';
import { CedarDiagnosticPanel } from './CedarDiagnosticPanel';
import { DigestDiffPanel } from './DigestDiffPanel';

const SUMMARY = {
  ADMITTED: copy.outcome.admitted.summary,
  DECLINED: copy.outcome.declined.summary,
  BLOCKED: copy.outcome.blocked.summary,
} as const;

export interface PeerHandshakeCardProps {
  handshake: PeerHandshake;
  className?: string;
}

/**
 * One peer, its four checks and its outcome. The three outcomes share this card so
 * a viewer compares like with like: the same four rows, stopping at a different
 * place, with the detail panel the outcome earns.
 */
export function PeerHandshakeCard({ handshake, className }: PeerHandshakeCardProps) {
  const { peer, steps, outcome, diagnostic, digestMismatch, spanId } = handshake;

  return (
    <Panel
      as="article"
      density="compact"
      tone={
        outcome === 'BLOCKED'
          ? 'blocked'
          : outcome === 'DECLINED'
            ? 'declined'
            : outcome === 'ADMITTED'
              ? 'admitted'
              : 'neutral'
      }
      className={cn('flex min-w-0 flex-col gap-4', className)}
    >
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <PanelTitle className="text-lg">{peer.name}</PanelTitle>
            <p className="truncate font-mono text-xs text-muted-foreground" title={peer.hostname}>
              {peer.hostname}
            </p>
          </div>
          {outcome ? <OutcomeBadge outcome={outcome} /> : null}
        </div>
        {outcome ? <p className="text-sm leading-snug text-pretty text-foreground">{SUMMARY[outcome]}</p> : null}
      </div>

      <ol className="flex flex-col gap-2.5">
        {steps.map((step, index) => (
          <StepRow
            key={step.id}
            index={index}
            label={copy.handshake.steps[step.id]}
            state={step.state}
            detail={step.detail}
          />
        ))}
      </ol>

      {diagnostic ? <CedarDiagnosticPanel diagnostic={diagnostic} /> : null}
      {digestMismatch ? (
        <DigestDiffPanel
          observed={digestMismatch.observed}
          approved={digestMismatch.approved}
          diff={digestMismatch.diff}
        />
      ) : null}

      {spanId ? (
        <div className="flex items-center gap-2 border-t border-border pt-3">
          <Eyebrow>{copy.handshake.outcomeLabel}</Eyebrow>
          <Identifier value={spanId} kind="spanId" tone="muted" size="sm" className="px-0" />
        </div>
      ) : null}
    </Panel>
  );
}
