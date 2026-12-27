import { Identifier } from '@/components/primitives/Identifier';
import { Eyebrow, Panel, PanelSubtitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { PsiState } from '@/lib/session';

/**
 * Two lists on opposite sides, sealed bytes between them, one number out.
 *
 * Set sizes are shown as buckets, and the note says in plain words that sizes are
 * inferable from message lengths — the architecture measured that and ADR-008
 * forbids claiming otherwise, so the screen states the limit instead of hiding it.
 */
export function PsiExchange({ state, className }: { state: PsiState; className?: string }) {
  const sealedActive = state.status === 'running';

  return (
    <Panel className={cn('@container flex min-w-0 flex-col gap-5', className)} aria-labelledby="psi-title">
      <div className="flex flex-col gap-1">
        <Eyebrow>{copy.psi.title}</Eyebrow>
        <h2 id="psi-title" className="sr-only">
          {copy.psi.title}
        </h2>
        <PanelSubtitle>{copy.psi.subtitle}</PanelSubtitle>
      </div>

      <div className="grid min-w-0 items-center gap-4 @xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-surface-2 p-3">
          <Eyebrow>{copy.psi.selfLabel}</Eyebrow>
          <span className="font-mono text-sm text-foreground">{state.selfSizeBucket ?? '—'}</span>
        </div>

        <div className="flex min-w-0 flex-col items-center gap-1.5 px-2">
          <svg width="96" height="16" viewBox="0 0 96 16" aria-hidden="true" className="text-sealed">
            <path
              d="M2 8h92"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="6 4"
              className={sealedActive ? 'animate-channel-flow' : undefined}
            />
          </svg>
          <span className="text-eyebrow text-center uppercase text-muted-foreground">{copy.psi.sealedLabel}</span>
          <span className="font-mono text-xs text-muted-foreground">
            {`${copy.psi.roundsLabel} ${state.round}/${state.totalRounds}`}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-surface-2 p-3">
          <Eyebrow>{copy.psi.peerLabel}</Eyebrow>
          <span className="font-mono text-sm text-foreground">{state.peerSizeBucket ?? '—'}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Eyebrow>{copy.psi.resultLabel}</Eyebrow>
          <span className="font-mono text-3xl leading-none tabular-nums text-foreground">
            {state.status === 'done' && state.matches !== undefined
              ? state.matches.toLocaleString('en-US')
              : state.status === 'running'
                ? copy.psi.running
                : copy.psi.idle}
          </span>
        </div>
        {state.resultHash ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Eyebrow>{copy.psi.resultHashLabel}</Eyebrow>
            <Identifier value={state.resultHash} kind="psiResultHash" tone="muted" size="sm" className="px-0" />
          </div>
        ) : null}
        <span className="font-mono text-xs text-faint-foreground">{state.protocol}</span>
      </div>

      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{copy.psi.sizesNote}</p>
    </Panel>
  );
}
