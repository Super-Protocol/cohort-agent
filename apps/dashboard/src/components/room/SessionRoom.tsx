import { cva } from 'class-variance-authority';
import { StandardChip } from '@/components/operator/StandardChip';
import { Identifier, IdentifierProvider } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import {
  type ActId,
  actIdOf,
  agentActivityOf,
  channelStateOf,
  checkStatesOf,
  markOf,
  partiesOf,
  reasonOf,
  roleOf,
  type SessionEvent,
} from '@/lib/room';
import type { BoardState, CrossingMessage, PeerHandshake, SelfSummary } from '@/lib/session';
import { ActHeader } from './ActHeader';
import { Agent } from './AgentOrb';
import { AnswerCard } from './AnswerCard';
import { Channel } from './Channel';
import { EnvelopeChip } from './EnvelopeChip';
import { FourChecks } from './FourChecks';
import { PeerPerimeter } from './PeerPerimeter';
import { Perimeter, PerimeterBody, PerimeterBoundary, PerimeterHead } from './Perimeter';
import { SealedExchange } from './SealedExchange';
import { SealedTile } from './SealedTile';
import { SessionTimeline } from './SessionTimeline';
import { SessionTopBar } from './SessionTopBar';

/**
 * One organization's view of one session.
 *
 * ## The thing to understand before changing this file
 *
 * A node knows its **own** inside and nothing of anyone else's. So this screen
 * shows one perimeter from the inside — the node running it — and every peer
 * from the outside: who they are, the four checks they passed, the channel, and
 * the envelopes that crossed between the two. A frame that drew the sponsor's
 * own records would be inventing them, and the concept's first draft did.
 * The screen that gets filmed is the clinic's, because the clinic is the hub.
 *
 * ## The composition
 *
 * One grid for the whole session: `requester | channel | this node | channel |
 * peers`, with the timeline underneath. Acts never swap the frame out — only
 * the column widths change, and they animate (`act-transition`). That is what
 * removes the "cropped fragments" reading: nothing appears or disappears, the
 * attention moves.
 *
 * ## Before anyone has asked (SUP-1353)
 *
 * A node does not know who is about to ask it. So there is no sponsor to draw
 * in the left-hand column at the first moment of a session, and a placeholder
 * one would be the single invented thing on a screen whose whole claim is that
 * it invents nothing. What the composition does instead is give that column's
 * width back — the sponsor's perimeter and its lane go to zero and the node's
 * own room and its pack take the space — and animate it open when the inbound
 * handshake lands. That is a column-width change, which is the one thing an act
 * is already allowed to do, so the opening act is now inside the act rules
 * rather than two thirds of an empty frame (`product-1-opening.png`, SUP-1334).
 */
/* The two channel lanes are a variable rather than a literal because a laptop
   gives some of them back: at 1920 they are 8rem of drawn connection between
   the walls, and at 1440 the same two lanes were 256px of a 1400px frame, paid
   for by the perimeters they connect in truncated names (SUP-1337). 6.5rem is
   as narrow as they go, because `channel open` is 99px and a lane narrower
   than its own label puts the label on a perimeter's wall. The line is still a
   line that runs wall to wall; it is shorter. */
const band = cva(
  'act-transition @max-stage/room:[--lane:6.5rem] grid min-h-0 grid-rows-[minmax(0,1fr)] [--lane:8rem]',
  {
    variants: {
      /**
       * Which widths the band is on: one per act, plus the one layout that is
       * not an act — nobody on the left yet.
       *
       * `awaited` keeps the five tracks and zeroes the first two, because the
       * transition between two templates only interpolates when both name the
       * same tracks in the same units. Its `60fr / 43fr` is the opening act's
       * own `52 / 25` split widened in place: the node's room stays the widest
       * thing on the frame and the laboratories its pack names get a column
       * worth reading, and the 103fr total is unchanged so the act's `fr` stays
       * the act's `fr`.
       */
      columns: {
        awaited: 'grid-cols-[minmax(0,0fr)_0rem_minmax(0,60fr)_var(--lane)_minmax(0,43fr)]',
        opening:
          '@max-stage/room:grid-cols-[minmax(0,29fr)_var(--lane)_minmax(0,42fr)_var(--lane)_minmax(0,29fr)] grid-cols-[minmax(0,26fr)_var(--lane)_minmax(0,52fr)_var(--lane)_minmax(0,25fr)]',
        /* The clinic's column is the widest thing on these two acts at 1920 and
           the one with the most room to give at 1440: what it holds while it
           thinks is text, and the two columns beside it are paying for their
           width in wrapped lines and folded blocks (SUP-1337). */
        question:
          '@max-stage/room:grid-cols-[minmax(0,29fr)_var(--lane)_minmax(0,42fr)_var(--lane)_minmax(0,29fr)] grid-cols-[minmax(0,26fr)_var(--lane)_minmax(0,52fr)_var(--lane)_minmax(0,25fr)]',
        /* The laboratories keep the widest column — they are the subject — and
           on a laptop the clinic takes its width from the sponsor instead,
           whose own column in this act is an orb and a boundary (SUP-1337). */
        laboratories:
          '@max-stage/room:grid-cols-[minmax(0,18fr)_var(--lane)_minmax(0,38fr)_var(--lane)_minmax(0,47fr)] grid-cols-[minmax(0,22fr)_var(--lane)_minmax(0,32fr)_var(--lane)_minmax(0,49fr)]',
        exchange: 'grid-cols-[minmax(0,30fr)_var(--lane)_minmax(0,48fr)_var(--lane)_minmax(0,25fr)]',
        /* On a laptop the two laboratories that did not answer are one line
           each and the one that did has room to spare, so the clinic takes the
           three `fr` it needs for its boundary row to read in two columns
           without wrapping every count (SUP-1337). */
        answer:
          '@max-stage/room:grid-cols-[minmax(0,39fr)_var(--lane)_minmax(0,45fr)_var(--lane)_minmax(0,20fr)] grid-cols-[minmax(0,39fr)_var(--lane)_minmax(0,42fr)_var(--lane)_minmax(0,23fr)]',
        proof:
          '@max-stage/room:grid-cols-[minmax(0,39fr)_var(--lane)_minmax(0,45fr)_var(--lane)_minmax(0,20fr)] grid-cols-[minmax(0,39fr)_var(--lane)_minmax(0,42fr)_var(--lane)_minmax(0,23fr)]',
      },
    },
    defaultVariants: { columns: 'question' },
  },
);

export interface SessionRoomProps {
  board: BoardState;
  events: readonly SessionEvent[];
  /** The study this session answers, from the brief the requester sent. */
  title: string;
  subtitle: string;
  elapsed: string;
  running?: boolean;
  /** Opens this session's receipts. Absent in the stories, where there are none. */
  onReceipts?: () => void;
  /** Opens the verdict over this session. Absent where there is nowhere to go. */
  onVerify?: () => void;
  className?: string;
}

export function SessionRoom({
  board,
  events,
  title,
  subtitle,
  elapsed,
  running = true,
  onReceipts,
  onVerify,
  className,
}: SessionRoomProps) {
  const act = actIdOf(board.act);
  /* Who asked, and who was asked: both are protocol facts the node holds, and
     neither depends on knowing a peer's role — which a node does not. A pack
     names its peers' hostnames and display names and nothing about what they
     are, so selecting these columns by role left every one of them empty
     against a real node (SUP-1312). */
  const requester = board.requester;
  const laboratories = board.peers;
  /* This node's own pack first: a session has a first moment, and before anyone
     has verified anyone the node still knows its own name and its own rule. */
  const self =
    board.self ?? board.organizations.find((node) => node.name === board.perimeter?.nodeName) ?? board.organizations[0];
  /* Once the answer exists the laboratories stop being the subject: the one
     that answered keeps its card, the other two keep their outcome and a line. */
  const compactPeers = act === 'exchange' || act === 'answer' || act === 'proof';

  return (
    /* Every `Identifier` on this screen is a Radix tooltip trigger, and one
       outside a provider throws — which the stories cannot catch, because the
       Storybook decorator supplies one for them (SUP-1312). */
    <IdentifierProvider>
      <div className={cn('@container/room canvas-plane flex h-full min-h-0 flex-col', className)}>
        <SessionTopBar
          title={title}
          subtitle={subtitle}
          parties={partiesOf(board)}
          elapsed={elapsed}
          running={running}
          onReceipts={onReceipts}
          onVerify={onVerify}
        />
        <ActHeader act={act} />
        {/* A laptop keeps the composition and gives the room the space back:
          tighter padding and tighter gaps, never a smaller type scale.
          The rail is the one band that is **not** shortened on a laptop. Its
          columns are a third narrower there, so a sentence that is one line at
          1920 wraps to two, and `auto-cols-fr` gives every entry the height of
          the tallest one: at 8.5 rem the rail had 80px for 113px of entry and
          drew every receipt chip below its own wall (SUP-1340). A rail that
          cannot show the receipt it names is not a shorter rail, it is a
          cropped one — so the rail keeps its 11 rem at both breakpoints and the
          laptop pays for it out of the perimeters, which scroll by design. */}
        <div className="@max-stage/room:gap-4 @max-stage/room:p-5 grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_11rem] gap-5 p-7">
          <div className={band({ columns: requester === undefined ? 'awaited' : act })}>
            <RequesterColumn peer={requester} board={board} act={act} />
            {/* The sponsor's lane, and nothing in it until there is a sponsor:
                a channel is a channel *to* somebody, and an idle line running
                into an empty column says a peer is there. The lane clips only
                while it is narrower than the label it carries, which is the
                420 ms the band takes to open; at its 8 rem rest width nothing
                is clipped and the live channel's glow reaches both walls as it
                always has. */}
            <div className="@container/lane @max-[7rem]/lane:overflow-hidden">
              {requester ? <Channel state={channelStateOf(requester.outcome)} carrying={carryingOf(board)} /> : null}
            </div>
            <SelfColumn self={self} board={board} act={act} />
            <div className="flex flex-col gap-4">
              {laboratories.map((peer) => (
                <Channel
                  key={peer.peer.hostname}
                  state={channelStateOf(peer.outcome)}
                  showLabel={act === 'laboratories' || peer.outcome === 'ADMITTED'}
                  className={compactPeers && peer.outcome !== 'ADMITTED' ? 'h-14 shrink-0' : 'flex-1'}
                />
              ))}
            </div>
            <div className="flex flex-col gap-4">
              {laboratories.map((peer, index) => (
                <PeerPerimeter
                  key={peer.peer.hostname}
                  peer={peer}
                  reason={reasonOf(peer, board.passport?.scope)}
                  showIntro={index === 0}
                  details={<PeerDetails peer={peer} />}
                  footnote={compactPeers && peer.outcome === 'ADMITTED' ? product.sealed.responderNote : undefined}
                  variant={compactPeers && peer.outcome !== 'ADMITTED' ? 'compact' : 'full'}
                  className={compactPeers && peer.outcome !== 'ADMITTED' ? undefined : 'flex-1'}
                />
              ))}
            </div>
          </div>
          <SessionTimeline events={events} />
        </div>
      </div>
    </IdentifierProvider>
  );
}

/* ------------------------------------------------------------------ columns */

/** The organization that asked. Seen from outside, plus what it sent and got. */
function RequesterColumn({ peer, board, act }: { peer?: PeerHandshake; board: BoardState; act: ActId }) {
  if (!peer) return <div />;
  const answered = board.result !== undefined;
  const question = board.perimeter?.crossing.find((message) => message.direction === 'in');

  return (
    <Perimeter
      label={product.room.perimeterTab}
      tone={answered ? 'live' : 'neutral'}
      state={act === 'laboratories' ? 'quiet' : 'normal'}
    >
      <PerimeterHead mark={markOf(peer.peer.name)} name={peer.peer.name} subtitle={roleOf(peer.peer.role, 'asked-us')}>
        {peer.outcome ? <OutcomeBadge outcome={peer.outcome} /> : null}
      </PerimeterHead>
      <PerimeterBody label={peer.peer.name}>
        {answered ? (
          <>
            <AnswerCard result={board.result} />
            {/* Where the reader goes to check the number for themselves. It used
                to fold away on a laptop, which left the sponsor's perimeter a
                third empty on the one frame that carries the answer (SUP-1337). */}
            <div className="@max-stage/room:p-3.5 rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.answer.verifyPrompt}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">{product.answer.verifyNote}</p>
            </div>
          </>
        ) : (
          <>
            <Agent
              state="waiting"
              size="sm"
              name={peer.peer.name}
              title={product.agent.waitingTitle}
              detail={product.agent.waitingDetail}
            />
            {question ? (
              <div
                className={cn(
                  '@max-stage/room:gap-2 @max-stage/room:p-3.5 grid gap-2.5 rounded-xl border border-border bg-surface-1 p-4',
                  /* While the laboratories are the subject, the question that
                     started the session is the first thing a laptop gives up. */
                  act === 'laboratories' && '@max-stage/room:hidden',
                )}
              >
                <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                  {product.room.questionAsked}
                </p>
                <p className="text-base">{question.summary}</p>
                <EnvelopeChip direction="in" schema={question.schema} note={product.room.exchanged} stamp="admitted" />
              </div>
            ) : null}
            {/* The slot the answer will land in, which on a laptop is the one
                thing in this column that is about a *later* act: until the
                result exists it is a card that says so, and the sponsor's four
                checks and the question it asked are what this act is (SUP-1337). */}
            <AnswerCard className="@max-stage/room:hidden" />
          </>
        )}
        {act === 'laboratories' ? null : (
          /* The four names, on every frame the four bars are on: at 1440 this
             block folded away and took the vocabulary of the whole product with
             it (CTO, 2026-12-29; SUP-1337). */
          <div className="grid gap-2">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.checks.title}</p>
            <FourChecks states={checkStatesOf(peer.steps, peer.outcome)} />
          </div>
        )}
      </PerimeterBody>
      <PerimeterBoundary label={product.room.boundaryLabel} hint={product.room.boundaryHint} rule={ruleOf(peer.peer)} />
    </Perimeter>
  );
}

/** This node's own perimeter — the only one shown from the inside. */
function SelfColumn({ self, board, act }: { self?: SelfSummary; board: BoardState; act: ActId }) {
  const perimeter = board.perimeter;
  if (!self) return <div />;
  const thinking = act === 'question';
  const working = act === 'question' || act === 'laboratories';
  /* The agent's conclusion is session state, not a moment: once the node has
     concluded, the sentence stays on the frame for the rest of the session and
     in the finished room. Drawing it only while the act was `question` made it a
     flicker — the agent concludes *because* it needs a laboratory, and the first
     handshake moves the act on in the same instant, so the one node-authored
     sentence in the product was on screen for less than a poll interval and gone
     afterwards (SUP-1341). The three-second hold the storyboard wants is the
     camera's to take, and this is what gives it something to hold. */
  const conclusion = perimeter?.agentConclusion;
  const crossing = perimeter?.crossing ?? [];
  /* The sealed exchange states the round it is on, so the same count as a tile
     would be the screen saying one thing twice. */
  const showingExchange = board.psi !== undefined && act !== 'question';
  const inside = (perimeter?.inside ?? []).filter((item) => !(showingExchange && item.kind === 'psi-round'));

  return (
    <Perimeter label={product.room.perimeterTabLive} tone="live">
      <PerimeterHead mark={markOf(self.name)} name={self.name} subtitle={roleOf(self.role, 'self')} />
      <PerimeterBody label={self.name}>
        {/* Waiting while the four checks run, because the agent has not
            started: the breath is the one thing on the frame that moves on its
            own, and it should not move before there is anything to think
            about. */}
        <Agent
          state={board.result ? 'settled' : act === 'opening' ? 'waiting' : 'thinking'}
          size={thinking ? 'lg' : 'md'}
          name={self.name}
          {...agentActivityOf(act, {
            ...(perimeter?.modelCall?.calls === undefined ? {} : { calls: perimeter.modelCall.calls }),
            answered: board.result !== undefined,
          })}
          titleClassName={thinking ? 'text-xl' : undefined}
          /* From the laboratories act on, a laptop reads the agent's second
             line off the act header instead: by then the header, the boundary
             row and the exchange say what it says, and the perimeter has all
             three to hold in 406px (SUP-1337). While the agent is the subject
             — the opening and the question — it keeps both lines. */
          detailClassName={act === 'opening' || act === 'question' ? undefined : '@max-stage/room:hidden'}
        />

        {conclusion ? (
          /* The hinge of the question scene at the scale the storyboard films;
             the same sentence, in the body scale, once the frame is about the
             laboratories, the exchange and the answer.
             A 1440 frame reads it in the two acts it is about — the agent is
             concluding, and the laboratories are being asked because of it —
             and folds it in the two after that, where it is the previous act's
             material and the perimeter has a sealed exchange and a boundary row
             to hold as well (CTO, 2026-12-30). Where it is on the frame it is
             whole, caveat included: no receipt carries the text of a model call
             and the sentence without that line would be a claim about a text
             nobody can check (SUP-1341). */
          <div
            className={cn(
              'grid gap-2 border-l-[3px] border-primary pl-4',
              (act === 'exchange' || act === 'answer' || act === 'proof') && '@max-stage/room:hidden',
            )}
          >
            <p className="text-eyebrow font-semibold uppercase text-primary">{product.agent.concluded}</p>
            {/* The display scale is for the frame the storyboard films; a
                laptop reads the same sentence at the scale the other four acts
                already show it in, which is the 40px the question act's own
                perimeter is short of (SUP-1337). */}
            <p
              className={cn(
                'leading-tight font-semibold tracking-tight',
                thinking ? '@max-stage/room:text-lg text-3xl' : 'text-lg',
              )}
            >
              {conclusion}
            </p>
            <p className="text-xs text-faint-foreground">{product.agent.conclusionCaveat}</p>
          </div>
        ) : null}

        {showingExchange && board.psi ? (
          /* Once the run is over the card is its facts in one row, at both
             widths: the drawing belongs to the act that is over, and at 1920
             the answer frame — the one the film is cut from — was slicing the
             clinic's own tiles to make room for it (CTO, 2026-12-30). */
          <SealedExchange
            psi={board.psi}
            selfLabel={product.sealed.selfLabel}
            peerLabel={product.sealed.peerLabel}
            settled={act === 'answer' || act === 'proof'}
          />
        ) : null}

        {/* Two columns while the clinic is the widest thing on the frame; one
            while the laboratories are, because a truncated count is worse than
            a taller list — and two again on a laptop, where the count is no
            longer truncated by a narrow column but wrapped (SUP-1337), and the
            63px a single column costs is the boundary row's own bottom. */}
        <div
          className={cn(
            'grid gap-4 *:min-w-0',
            act === 'laboratories' ? '@max-stage/room:grid-cols-2 grid-cols-1' : 'grid-cols-2',
          )}
        >
          <div className="grid min-w-0 content-start gap-2 *:min-w-0">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.room.staysInside}</p>
            {/* An eyebrow with nothing under it is a hole, and the column beside
                this one has said `Nothing has crossed yet.` since SUP-1309. The
                agent not having read anything is a fact about the session. */}
            {inside.length === 0 ? (
              <p className="text-sm text-muted-foreground">{product.room.nothingInside}</p>
            ) : (
              /* A plinth each while the agent is reading its own records, and a
                 line each after that act: the counts are what the question act
                 is *about* — "nothing it reads can leave this perimeter" is its
                 own header — and from the laboratories act on they are the
                 perimeter's standing ledger under a frame that has moved on.
                 Every fact stays, lock included; what folds is the surface the
                 three of them stood on, which at 1920 was the clinic's own
                 inside cut by its wall in two acts of five (SUP-1354). */
              inside.map((item) => (
                <SealedTile key={item.kind} label={item.label} count={String(item.count)} quiet={!thinking} />
              ))
            )}
          </div>
          <div className="grid min-w-0 content-start gap-2 *:min-w-0">
            {/* A2A acts on exactly this: the envelopes that crossed the wall.
                One chip on the heading of the list rather than one per envelope —
                a chip on every card is a badge collection, and the schema name on
                the envelope is the claim a reader is here for (`StandardChip`).

                It folds away at the laptop breakpoint with the rest of the third
                tier of detail, and that is not a compromise: the chip is the last
                thing on this column a reader should notice, and at 1440 the four
                extra pixels of its row were the clinic's own perimeter cut by its
                wall — the exact regression SUP-1354 removed. */}
            <p className="flex min-w-0 items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
              <span className="min-w-0 truncate">{product.room.crosses}</span>
              <StandardChip id="a2a" className="@max-stage/room:hidden" />
            </p>
            {crossing.length === 0 ? (
              <p className="text-sm text-muted-foreground">{product.room.nothingCrossed}</p>
            ) : (
              crossing.map((message) => (
                <EnvelopeChip
                  key={`${message.schema}-${message.hash}`}
                  direction={message.direction}
                  schema={message.schema}
                  note={message.summary}
                  stamp={stampOf(message)}
                  tone={message.schema === 'PsiRound' ? 'sealed' : 'crossed'}
                />
              ))
            )}
          </div>
        </div>

        {/* What the agent works *with*, shown while it is actually working with
            it: by the laboratory act the question is who answers, and by the
            answer act the frame has the answer to carry. */}
        {thinking ? (
          <div className="@max-stage/room:hidden grid grid-cols-2 gap-4 *:min-w-0">
            {/* Verified because the node made the call, not because the screen
                says so: `agent.model.call` carries the endpoint's digest and
                signer binding, and without the span there is nothing to claim. */}
            <Dependency
              title={product.agent.modelEndpoint}
              note={product.agent.modelEndpointNote}
              verified={perimeter?.modelCall !== undefined}
            />
            <Dependency title={product.agent.recordsService} note={product.agent.recordsServiceNote} />
          </div>
        ) : null}

        {board.passport && working ? (
          <div className="@max-stage/room:hidden flex items-start gap-3 rounded-xl border border-border bg-surface-1 px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{product.agent.passportTitle}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {board.passport.scope.kMin}–{board.passport.scope.kMax} · {product.agent.passportNote}
              </p>
            </div>
          </div>
        ) : null}
      </PerimeterBody>
      <PerimeterBoundary label={product.room.boundaryLabel} hint={product.room.boundaryHint} rule={ruleOf(self)} />
    </Perimeter>
  );
}

function Dependency({ title, note, verified }: { title: string; note: string; verified?: boolean }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-border bg-surface-1 px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>
      </div>
      {verified ? (
        <span className="shrink-0 rounded-full border border-admitted-border bg-admitted-surface px-2 py-0.5 text-xs font-semibold text-admitted">
          {product.checks.state.pass}
        </span>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------- derivations */

function PeerDetails({ peer }: { peer: PeerHandshake }) {
  return (
    <div className="grid gap-1.5 text-xs text-muted-foreground">
      {peer.diagnostic ? (
        <p>
          {peer.diagnostic.reason}
          {peer.diagnostic.policyIds.length > 0 ? ` · ${peer.diagnostic.policyIds.join(', ')}` : ''}
        </p>
      ) : null}
      {peer.digestMismatch ? (
        <p className="flex flex-wrap items-center gap-1.5">
          <Identifier value={peer.digestMismatch.observed} kind="digest" size="sm" tone="blocked" />
          <Identifier value={peer.digestMismatch.approved} kind="digest" size="sm" tone="muted" />
        </p>
      ) : null}
      {peer.spanId ? <Identifier value={peer.spanId} kind="spanId" size="sm" tone="muted" /> : null}
    </div>
  );
}

function ruleOf(node: SelfSummary): string {
  return node.rules?.[0]?.text ?? product.room.boundaryHint;
}

function stampOf(message: CrossingMessage): string | undefined {
  if (message.k === undefined) return undefined;
  return `k ≥ ${message.k}${message.width ? `, width ${message.width}` : ''}`;
}

function carryingOf(board: BoardState): string | undefined {
  if (board.act !== 'result') return undefined;
  return board.perimeter?.crossing.find((message) => message.direction === 'out')?.schema;
}
