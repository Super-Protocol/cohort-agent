import { HandshakePanel } from '@/components/handshake/HandshakePanel';
import { DemoHeader } from '@/components/header/DemoHeader';
import { NodeCard } from '@/components/nodes/NodeCard';
import { PassportScope } from '@/components/passport/PassportScope';
import { PerimeterView } from '@/components/perimeter/PerimeterView';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import type { UnavailableReason } from '@/components/product/ProductUnavailable';
import { PsiExchange } from '@/components/psi/PsiExchange';
import { CohortResultCard } from '@/components/result/CohortResultCard';
import { VerifyTerminal } from '@/components/verify/VerifyTerminal';
import { copy } from '@/copy/dashboard';
import { product } from '@/copy/product';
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
  /* The exchange and the answer are the same arrangement, one panel apart: the run
     is read beside the perimeter it happened inside, and the result card joins it
     once there is a result. Rendered only in `result`, the exchange panel could
     state nothing but `done` — the rounds cross before a result does — and a
     laboratory, which runs the protocol and is sent no answer, drew no panel at
     all (SUP-1277, SUP-1284: the same defect from both ends). The act carries the
     panel rather than the laboratories column, because stacked under three
     laboratory cards the exchange falls past the bottom of the 1080 frame
     (`expectFitsTheStage`). */
  const withExchange = act === 'exchange' || act === 'result';
  /* Whether anything stands beside the answer. A sponsor holds no passport of its own and runs no
     intersection, so its result act has one column and the answer takes the frame rather than
     sitting next to an empty one (SUP-1284). */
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
              </div>
            </div>
          ) : null}

          {withExchange ? (
            /* Two columns, each read top to bottom: how the rights narrowed and what
               was matched on the left, what left the perimeter and what the requester
               got on the right. Stacked, the answer falls past the bottom of a 1080
               frame, and the answer is the point of the scene.

               The exchange act is this scene without its last panel. The conclusion
               stays on screen while the run is in flight — the run is what the
               conclusion asked for — and is dropped once the answer is there, which
               is where the design spends it. */
            <div className={cn('grid min-w-0 flex-1 content-start gap-6', asidePanels && '@5xl:grid-cols-2')}>
              {asidePanels ? (
                <div className="flex min-w-0 flex-col gap-6">
                  {state.passport ? <PassportScope state={state.passport} /> : null}
                  {state.psi ? <PsiExchange state={state.psi} /> : null}
                </div>
              ) : null}
              <div className="flex min-w-0 flex-col gap-6">
                {state.perimeter ? <PerimeterView state={state.perimeter} showConclusion={act === 'exchange'} /> : null}
                {act === 'result' ? <CohortResultCard result={state.result} /> : null}
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </IdentifierProvider>
  );
}

/**
 * What the board says instead of a state.
 *
 * `unreachable` is the board's own sentence, because it is the state this screen
 * was designed around. The other four are the door's, and they are the product
 * copy's words rather than the board's: a person who is signed out, has no role,
 * is holding a token the node refused, or whose organization's identity provider
 * is not the approved version is told the same thing on whichever screen they
 * happened to have open (ADR-010 §1.2, §1.5, §6).
 */
const BOARD_TITLE: Record<UnavailableReason, string> = {
  loading: copy.common.loading,
  unreachable: copy.common.unreachable,
  'signed-out': product.state.signedOut,
  'no-role': product.state.noRole,
  rejected: product.state.rejected,
  'provider-unattested': product.state.providerUnattested,
};

/** Shown while the dashboard has no state yet. The board never invents one. */
export function DemoBoardUnavailable({ reason }: { reason: UnavailableReason }) {
  return (
    <div className="flex min-h-full flex-col items-start justify-center gap-2 bg-background px-8 py-16">
      <p className="text-xl font-semibold text-foreground">{BOARD_TITLE[reason]}</p>
      {reason === 'unreachable' ? (
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{copy.common.unreachableHint}</p>
      ) : null}
    </div>
  );
}
