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
 *
 * A finished run with nothing to show says which kind of nothing it has. The server half of
 * ECDH-PSI produces no output, so the laboratory's panel reports the exchange it ran and no
 * result — which is a different sentence from "the matching has not started", and the panel used
 * to print the second one over two completed rounds and a result hash (SUP-1284).
 */
export function PsiExchange({ state, className }: { state: PsiState; className?: string }) {
  const sealedActive = state.status === 'running';
  const done = state.status === 'done';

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
          {/* A peer's input size is on that peer's own `psi.run` receipt, which this board does not
              read. Once the exchange has happened the panel says where the number is rather than
              leaving a dash next to a finished run. */}
          {state.peerSizeBucket !== undefined ? (
            <span className="font-mono text-sm text-foreground">{state.peerSizeBucket}</span>
          ) : state.status === 'idle' ? (
            <span className="font-mono text-sm text-foreground">—</span>
          ) : (
            <span className="text-xs leading-relaxed text-pretty text-muted-foreground">
              {copy.psi.peerBucketElsewhere}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Eyebrow>{copy.psi.resultLabel}</Eyebrow>
          {state.matches !== undefined && done ? (
            <span className="font-mono text-3xl leading-none tabular-nums text-foreground">
              {state.matches.toLocaleString('en-US')}
            </span>
          ) : (
            <span className="min-w-0 text-sm leading-snug text-pretty text-muted-foreground">{matchesLine(state)}</span>
          )}
        </div>
        {state.resultHash !== undefined || done ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Eyebrow>{copy.psi.resultHashLabel}</Eyebrow>
            {state.resultHash !== undefined ? (
              <Identifier value={state.resultHash} kind="psiResultHash" tone="muted" size="sm" className="px-0" />
            ) : (
              // The side that learns nothing hashes nothing. Said, rather than left out, so the
              // laboratory's board shows visibly no result beside its two completed rounds.
              <span className="text-xs leading-relaxed text-pretty text-muted-foreground">{copy.psi.noResultHash}</span>
            )}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col items-start gap-0.5 @xl:items-end">
          <span className="font-mono text-xs text-faint-foreground">{state.protocol}</span>
          {state.libraryVersion ? (
            <span className="font-mono text-xs text-faint-foreground">
              {`${copy.psi.libraryLabel} ${state.libraryVersion}`}
            </span>
          ) : null}
        </div>
      </div>

      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{copy.psi.sizesNote}</p>
    </Panel>
  );
}

/**
 * What stands where the count would be, when there is no count.
 *
 * Four states and four sentences, because one string across all of them is what put
 * `Not started` under `Rounds 2/2` and a result hash. A run that is over and has no number
 * carries the reason it has none: the server half of the protocol is given no output, and a node
 * that ran the client half and still reported nothing is a node that says so about itself rather
 * than claiming the protocol withheld it.
 */
function matchesLine(state: PsiState): string {
  if (state.status === 'running') return copy.psi.running;
  if (state.status === 'idle') return copy.psi.idle;
  return state.side === 'server' ? copy.psi.serverHalf : copy.psi.unreported;
}
