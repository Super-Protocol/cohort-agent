import { HandshakePanel } from '@/components/handshake/HandshakePanel';
import { DemoHeader } from '@/components/header/DemoHeader';
import { NodeCard } from '@/components/nodes/NodeCard';
import { PassportScope } from '@/components/passport/PassportScope';
import { PerimeterView } from '@/components/perimeter/PerimeterView';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { PsiExchange } from '@/components/psi/PsiExchange';
import { CohortResultCard } from '@/components/result/CohortResultCard';
import { VerifyTerminal } from '@/components/verify/VerifyTerminal';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { BoardState } from '@/lib/session';
import { TrustedChannel } from './TrustedChannel';

export interface DemoBoardProps {
  state: BoardState;
  /** Frozen clock for stories and the design check. */
  now?: Date;
  className?: string;
}

/**
 * The whole filmed screen.
 *
 * `state.act` decides the arrangement, and the act is derived from live session
 * state by the node — it is not a slide index. If the session stalls, the board
 * stalls with it; there is no path through this component that advances without
 * the node advancing.
 */
export function DemoBoard({ state, now, className }: DemoBoardProps) {
  const { act, organizations, peers } = state;
  /* Which acts keep the organizations beside the main panel, and which give the
     panel the whole frame. The rules are on screen while the question is "who set
     the boundary"; once the question is "what happened at the boundary", the
     organizations shrink to their evidence and then step out entirely. */
  const withOrganizations = act === 'question' || act === 'labs';
  /* The exchange panel belongs to whichever act the node is actually in. A laboratory runs the
     server half of the protocol and emits no `CohortResult`, so its session never reaches the
     result act and the panel was never drawn on the one board the storyboard asks to show "the
     same run with no result" (SUP-1284). The act stays derived; what changed is that the panel is
     no longer tied to an act only the requesting side reaches. */
  const asidePanels = state.passport !== undefined || state.psi !== undefined;

  return (
    <IdentifierProvider>
      <div className={cn('flex min-h-full min-w-0 flex-col bg-background', className)}>
        <DemoHeader state={state.header} now={now} />

        <main className="@container flex min-w-0 flex-1 flex-col gap-6 px-8 py-6">
          {/* No card until a node has been verified, and therefore no channel
              between the cards either: `every` on an empty list is true, and a
              channel drawn as established before anything was checked would be
              the one claim on this screen with nothing behind it (SUP-1249). */}
          {act === 'organizations' && organizations.length > 0 ? (
            <div className="grid min-w-0 flex-1 content-center gap-4 @4xl:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)]">
              {organizations[0] ? <NodeCard node={organizations[0]} /> : null}
              <TrustedChannel active={organizations.every((o) => o.channelEstablished)} />
              {organizations[1] ? <NodeCard node={organizations[1]} /> : null}
            </div>
          ) : null}

          {act === 'proof' ? (
            <VerifyTerminal
              status={state.verify?.status ?? 'idle'}
              lines={state.verify?.lines ?? []}
              bundlePath={`receipts/${state.header.sessionId}`}
              className="flex-1"
            />
          ) : null}

          {withOrganizations ? (
            <div className="grid min-w-0 flex-1 gap-6 @6xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-4">
                {organizations.map((node) => (
                  <NodeCard
                    key={node.hostname}
                    node={node}
                    density="compact"
                    /* In the question act the subject is one perimeter, so only
                       that node's boundary is on screen; the other card stays at
                       its evidence. Both sets of rules were read in scene 1. */
                    showPolicy={act === 'question' && node.hostname === state.perimeter?.nodeHostname}
                  />
                ))}
              </div>

              <div className="flex min-w-0 flex-col gap-6">
                {act === 'question' && state.perimeter ? <PerimeterView state={state.perimeter} /> : null}
                {act === 'labs' ? <HandshakePanel peers={peers} /> : null}
                {state.psi ? <PsiExchange state={state.psi} /> : null}
              </div>
            </div>
          ) : null}

          {act === 'result' ? (
            /* Two columns, each read top to bottom: how the rights narrowed and what
               was matched on the left, what left the perimeter and what the requester
               got on the right. Stacked, the answer falls past the bottom of a 1080
               frame, and the answer is the point of the scene. */
            <div
              className={cn(
                'grid min-w-0 flex-1 content-start gap-6',
                /* The requester holds no passport of its own and runs no intersection, so its
                   result act has one column and the answer takes the frame rather than sitting
                   beside an empty one. */
                asidePanels && '@5xl:grid-cols-2',
              )}
            >
              {asidePanels ? (
                <div className="flex min-w-0 flex-col gap-6">
                  {state.passport ? <PassportScope state={state.passport} /> : null}
                  {state.psi ? <PsiExchange state={state.psi} /> : null}
                </div>
              ) : null}
              <div className="flex min-w-0 flex-col gap-6">
                {state.perimeter ? <PerimeterView state={state.perimeter} showConclusion={false} /> : null}
                <CohortResultCard result={state.result} />
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </IdentifierProvider>
  );
}

/** Shown while the dashboard has no state yet. The board never invents one. */
export function DemoBoardUnavailable({ reason }: { reason: 'loading' | 'unreachable' }) {
  return (
    <div className="flex min-h-full flex-col items-start justify-center gap-2 bg-background px-8 py-16">
      <p className="text-xl font-semibold text-foreground">
        {reason === 'loading' ? copy.common.loading : copy.common.unreachable}
      </p>
      {reason === 'unreachable' ? (
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{copy.common.unreachableHint}</p>
      ) : null}
    </div>
  );
}
