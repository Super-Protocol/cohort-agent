/**
 * The view contract of the product surface designed in SUP-1309.
 *
 * `src/lib/session.ts` stays the contract for node state and is reused as-is.
 * This file adds what the audit board never needed, and the rule the CTO set on
 * 2026-12-29 governs all of it:
 *
 * > **The node serves receipts; the glossary serves sentences.**
 *
 * So a wire type here carries span names and typed attributes and no English,
 * and the view model beside it carries the sentence this frontend rendered from
 * them out of `src/copy/product.ts`. Two reasons it is that way round: the copy
 * stays in one file, the one the Videographer works from (SUP-1310); and no
 * English goes into the measured node image, where every copy edit would change
 * the image digest and re-pin the listing (SUP-1292).
 *
 * The one node-authored sentence in the product is the agent's own conclusion,
 * and it already exists on `PerimeterState`.
 */
import { product } from '@/copy/product';
import type {
  BoardAct,
  BoardState,
  HandshakeStep,
  HandshakeStepId,
  Outcome,
  PassportScopeState,
  PeerHandshake,
  StepState,
} from '@/lib/session';

/**
 * Which act the Session Room is in. Derived from session state, never set by
 * hand — the same rule as `BoardState.act`, with `opening` and `answer` split
 * out because the narration (SUP-1311) names them separately.
 */
export type ActId = 'opening' | 'question' | 'laboratories' | 'exchange' | 'answer' | 'proof';

/** The acts in order. The source of the future entries on the timeline. */
export const ACTS: readonly ActId[] = ['opening', 'question', 'laboratories', 'exchange', 'answer', 'proof'];

/**
 * The board's act, as the Session Room names it.
 *
 * `BoardAct` is the audit board's vocabulary (SUP-1249) and `ActId` is the
 * narration's (SUP-1311); the session is in one act and the two names for it are
 * one mapping, here, so the frame and the rail cannot be told different things.
 */
const ACT_OF: Record<BoardAct, ActId> = {
  organizations: 'opening',
  question: 'question',
  labs: 'laboratories',
  exchange: 'exchange',
  result: 'answer',
  proof: 'proof',
};

export function actIdOf(act: BoardAct): ActId {
  return ACT_OF[act];
}

/* -------------------------------------------------------------------- wire */

/**
 * One receipt, as the node serves it (SUP-1313).
 *
 * A pure projection: one entry per receipt **this node wrote**, ordered by
 * receipt end time then span id, carrying the span name verbatim and only the
 * typed attributes a sentence template may interpolate. No text, no state, and
 * no entry for anything that has not happened.
 *
 * `name` is a `SpanName` from `packages/receipts/src/attributes.ts`. The frontend
 * does not require it to be one: a name it has no template for is rendered raw.
 */
export interface SessionReceipt {
  /** `handshake.outcome.span_id` and its equivalents — the id in the bundle. */
  spanId: string;
  /** The span name, verbatim, e.g. `handshake.outcome`. */
  name: string;
  /** Receipt end time, ISO 8601 UTC. */
  at: string;
  /** `peer.hostname`'s display name, where the span has one. */
  peer?: string;
  /** `outcome`, on `handshake.outcome`. */
  outcome?: Outcome;
  /**
   * `stage`, on `handshake.outcome` — where the handshake stopped, verbatim.
   *
   * In either spelling: the node's own outcome prefixes it (`attestation.digest`)
   * and the peer verifier's refusal does not (`digest`). The reader normalises
   * them, because they are the same stage written by the two halves of one
   * handshake (`stepOfStage`; SUP-1363).
   */
  stage?: string;
  /** The A2A schema, on `egress.message`. */
  schema?: string;
  /** Which way an `egress.message` went, from this node's point of view. */
  direction?: 'in' | 'out';
}

/* --------------------------------------------------------------- view model */

/**
 * One line of the session timeline, after this frontend has rendered it.
 *
 * `text` is **ours**, from `product.ts`, and is absent when no template matches
 * the span name — the row then shows the name raw rather than a guess. `at` and
 * `receipt` are absent on a `next` row, which is a step from the act list that
 * has not happened and therefore has no receipt and no time.
 */
export interface SessionEvent {
  id: string;
  /** Span name for a receipt row; the act id for a future step. */
  name: string;
  /** Absent on a `next` row. */
  at?: string;
  /** The sentence, when there is a template for this name. */
  text?: string;
  /** The chip: the span name, with `× n` when repeats were folded. */
  receipt?: string;
  state: 'done' | 'now' | 'next';
}

/**
 * Fold a node's receipts into the rail, and say what has not happened yet.
 *
 * Consecutive receipts of the same span name become one row with `× n`. An
 * attribute is interpolated into the sentence only when every receipt in the
 * group agrees on it: three `handshake.outcome` receipts with three different
 * outcomes fold into "three peers answered" and never into one peer's verdict.
 *
 * The last receipt row is `now` — it is what the session has just done, which is
 * the act it is in; every earlier one is `done`. The acts after it are appended
 * as `next` rows from `ACTS`, with no timestamp and no receipt chip.
 */
export function sessionEventsOf(
  receipts: readonly SessionReceipt[],
  act: ActId,
  /**
   * How many folded rows of the past the rail shows. A real session writes more
   * receipts than a rail has room for, so it is a window onto the end of it —
   * and it says how many it left behind rather than quietly dropping them. The
   * whole list is the Receipts view's job.
   */
  limit = 5,
): SessionEvent[] {
  const groups: SessionReceipt[][] = [];
  for (const receipt of receipts) {
    const last = groups.at(-1);
    if (last && last[0].name === receipt.name) last.push(receipt);
    else groups.push([receipt]);
  }

  const shown = groups.slice(-limit);
  const hidden = groups.length - shown.length;

  const past: SessionEvent[] = shown.map((group, index) => ({
    id: group[0].spanId,
    name: group[0].name,
    at: timeOf(group[0].at),
    text: sentenceOf(group),
    receipt: group.length > 1 ? `${group[0].name} × ${group.length}` : group[0].name,
    state: index === shown.length - 1 ? 'now' : 'done',
  }));

  if (hidden > 0) {
    past.unshift({
      id: 'earlier',
      name: 'earlier',
      text: fill(product.timeline.earlier, { count: receiptsIn(groups.slice(0, hidden)) }),
      state: 'done',
    });
  }

  const ahead = ACTS.slice(ACTS.indexOf(act) + 1).map<SessionEvent>((id) => ({
    id: `act:${id}`,
    name: id,
    text: product.timeline.ahead[id],
    state: 'next',
  }));

  return [...past, ...ahead];
}

/** `2026-12-28T20:39:04.184Z` → `20:39:04`. The node's clock, never the browser's. */
function timeOf(at: string): string {
  return at.slice(11, 19);
}

/** The one attribute value a whole group agrees on, or `undefined`. */
function agreed<K extends keyof SessionReceipt>(
  group: readonly SessionReceipt[],
  key: K,
): SessionReceipt[K] | undefined {
  const first = group[0][key];
  return group.every((receipt) => receipt[key] === first) ? first : undefined;
}

/**
 * The sentence for a folded group, or `undefined` for a span name this release
 * has no template for. Templates live in `product.ts`; this chooses between them.
 */
function sentenceOf(group: readonly SessionReceipt[]): string | undefined {
  const { timeline } = product;
  const name = group[0].name;
  const count = group.length;
  const peer = agreed(group, 'peer');
  const outcome = agreed(group, 'outcome');
  const schema = agreed(group, 'schema');
  const direction = agreed(group, 'direction');

  if (name === 'handshake.outcome') {
    if (count > 1) return fill(timeline.handshakeOutcomeMany, { count });
    if (peer === undefined || outcome === undefined || outcome === 'ERROR') return timeline.handshakeOutcomeOne;
    return fill(timeline.handshakeOutcome[outcome], { peer });
  }
  if (name === 'egress.message') {
    if (schema === undefined) return fill(timeline.messageMany, { count });
    const template = direction === 'in' ? timeline.messageIn : timeline.messageOut;
    return fill(count > 1 ? `${template} ${timeline.timesSuffix}` : template, { schema, count, peer: peer ?? '' });
  }
  const simple = timeline.spans[name];
  if (simple === undefined) return undefined;
  return count > 1 ? fill(`${simple} ${timeline.timesSuffix}`, { count }) : simple;
}

/** How many receipts a run of groups holds, which is what "earlier" counts. */
function receiptsIn(groups: readonly SessionReceipt[][]): number {
  return groups.reduce((total, group) => total + group.length, 0);
}

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));
}

/* ------------------------------------------------------------------- roles */

/**
 * The roles an organization pack carries, as `trust.boundary.role` spells them.
 *
 * The vocabulary is the pack's and not the screen's: every `pack.json` under
 * `policies/` says `sponsor`, `clinic` and `laboratory`, and those are the only
 * three values a node ever serves. The Session Room was written against
 * `pharma` and `lab`, which no pack has ever held, so the sponsor's column and
 * all three laboratory columns were empty against a real node (SUP-1312) — a
 * fixture spelling can only be caught against the thing that produces the value.
 */
export const ROLE = { requester: 'sponsor', records: 'clinic', laboratory: 'laboratory' } as const;

/** The organization that asked. One per session, and seen from outside. */
export function isRequester(role: string): boolean {
  return role === ROLE.requester;
}

/** An organization that may answer one. Three of them in the storyboard. */
export function isLaboratory(role: string): boolean {
  return role === ROLE.laboratory;
}

/**
 * The line under an organization's name.
 *
 * Its role when the node has one. It reaches this node two ways, and both are
 * somebody's signature: the peer's own published status, and — since SUP-1352 —
 * this organization's own signed entity set, which gives every approved agent a
 * role and is what lets the opening act name a laboratory before it has spoken
 * to one. Where there is neither, the line is the **relation**, which the
 * protocol does tell this node: who asked it, and who it asked. A board that
 * filled the gap with "Sponsor" would be claiming a role nobody signed.
 */
export function roleOf(role: string, relation: 'self' | 'asked-us' | 'we-asked'): string {
  const known = product.roles[role];
  if (known !== undefined) return known;
  if (relation === 'asked-us') return product.room.roleAskedUs;
  if (relation === 'we-asked') return product.room.roleWeAsked;
  return role;
}

/* ------------------------------------------------------------ the agent */

/**
 * What this node's own agent is doing, in the act the session is in.
 *
 * Every act has its own line, including the first one. The mapper used to fall
 * through to the answered pair for any act it had no branch for, so the opening
 * frame — step 1 of 6, before a single handshake — read *"Answered: what left
 * this perimeter was a range, and nothing else"* (SUP-1312). That is the screen
 * asserting a result the node has not produced, which is the one thing this
 * surface exists not to do.
 *
 * `answered` is the result document itself, not the act: a node reaches the
 * answer act whenever a `CohortResult` crossed its boundary in either
 * direction, and the side that *received* nothing — a laboratory runs the
 * protocol and is sent no answer — has no result to speak of.
 */
export function agentActivityOf(
  act: ActId,
  { calls, answered }: { calls?: number; answered: boolean },
): { title: string; detail: string } {
  if (act === 'opening') return { title: product.agent.openingTitle, detail: product.agent.openingDetail };
  if (act === 'question') {
    return {
      title: product.agent.readingTitle,
      detail: calls === undefined ? product.agent.readingDetail : `${calls} ${product.agent.readingDetail}`,
    };
  }
  if (act === 'laboratories') return { title: product.agent.askingTitle, detail: product.agent.askingDetail };
  if (act === 'exchange') return { title: product.agent.exchangingTitle, detail: product.agent.exchangingDetail };
  if (answered) return { title: product.agent.answeredTitle, detail: product.agent.answeredDetail };
  return { title: product.agent.doneTitle, detail: product.agent.doneDetail };
}

/* ---------------------------------------------------------------- channels */

/** What is drawn between two perimeters. Derived, never stored. */
export type ChannelState = 'idle' | 'live' | 'declined' | 'cut';

/**
 * How a channel's state follows from the handshake that produced it: an outcome
 * the screen does not have yet is `idle`, and `ERROR` is never a channel state —
 * a configuration fault must not look like a privacy decision (ADR-003).
 */
export function channelStateOf(outcome: Outcome | undefined): ChannelState {
  if (outcome === 'ADMITTED') return 'live';
  if (outcome === 'DECLINED') return 'declined';
  if (outcome === 'BLOCKED') return 'cut';
  return 'idle';
}

/* ------------------------------------------------------------ four checks */

/** `declined` is a rendering state, not a protocol one: the engine said no. */
export type CheckState = StepState | 'declined';

/** The four checks, in the order the handshake runs them. */
export const CHECK_ORDER: readonly HandshakeStepId[] = ['evidence', 'chain', 'digest', 'boundary'];

/** The states of a handshake that has not been attempted: four, all pending. */
export const NOT_STARTED: CheckState[] = ['pending', 'pending', 'pending', 'pending'];

/** Project the protocol's own step list onto the four the screen draws. */
export function checkStatesOf(steps: readonly HandshakeStep[], outcome?: Outcome): CheckState[] {
  return CHECK_ORDER.map((id) => {
    const step = steps.find((candidate) => candidate.id === id);
    if (!step) return 'pending';
    if (step.state === 'fail' && outcome === 'DECLINED') return 'declined';
    return step.state;
  });
}

/** The check that stopped a handshake, or `undefined` if none did. */
export function failedCheckOf(steps: readonly HandshakeStep[]): HandshakeStepId | undefined {
  return steps.find((step) => step.state === 'fail')?.id;
}

/* -------------------------------------------------------- outcome sentence */

/**
 * One sentence about a peer, twelve words at most (CEO, 2026-12-29) — and a
 * projection of this peer's own state, never a constant.
 *
 * It is keyed on the check that stopped the handshake, because that is what the
 * outcome means: a BLOCKED peer that failed the chain check did not fail the
 * version check, and a screen that said it did would be the one thing this
 * design must not do. When there is no template for the case, the engine's own
 * line is rendered instead of a sentence of ours.
 */
export function reasonOf(peer: PeerHandshake, scope?: PassportScopeState['scope']): string {
  const { outcome } = peer;
  if (outcome === undefined) return product.outcome.waiting.line;
  if (outcome === 'ADMITTED') return product.outcome.admitted.line;

  const failed = failedCheckOf(peer.steps);
  if (outcome === 'DECLINED') {
    const counter = peer.diagnostic?.counterProposal;
    if (failed === 'boundary' && counter !== undefined && scope !== undefined) {
      return fill(product.outcome.declined.counter, { to: counter.to, kMin: scope.kMin, kMax: scope.kMax });
    }
    if (failed === 'boundary') return product.outcome.declined.rules;
    return peer.diagnostic?.reason ?? product.outcome.declined.rules;
  }

  if (failed !== undefined && failed !== 'boundary') return product.outcome.blocked[failed];
  /* No failed check on record, so there is no check to name. The one thing the
     outcome itself says is that it stopped before anything moved — the version
     line would be this screen picking a reason the receipts do not carry. */
  return peer.diagnostic?.reason ?? product.outcome.blocked.boundary;
}

/* ----------------------------------------------------------------- display */

/** Two letters: `Laboratory A` → `LA`, `Clinic` → `CL`. Roles, never brands. */
export function markOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '??';
  if (words.length > 1) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  return words[0].slice(0, 2).toUpperCase();
}

/* ------------------------------------------------------------------- lists */

/**
 * A row of the sessions list — the page a person lands on (CEO, 2026-12-29).
 *
 * A session with three laboratories has three handshake outcomes and one
 * result, so there is no single "the outcome": `end` is what the session itself
 * produced, and `outcomes` counts the decisions that got it there.
 */
export interface SessionSummary {
  id: string;
  /** Display names of the organizations that took part, in pack order. */
  participants: string[];
  /** What the session produced: a band, a suppression, or nothing at all. */
  end: 'range' | 'suppressed' | 'none';
  /** How the handshakes in it went. Every peer is in exactly one bucket. */
  outcomes: { admitted: number; declined: number; blocked: number };
  /** The verdict of the last `verify` run over this session, if one has run. */
  verdict?: 'VERIFIED' | 'INCOMPLETE' | 'NOT VERIFIED';
  startedAt: string;
  /** Rendered duration, e.g. `4 m 38 s`. */
  duration: string;
}

/**
 * One of the ten steps `verify` runs, as a person reads it.
 *
 * `id` is the CLI's own step id, so the screen and the transcript can be lined
 * up; `text` is this design's plain-language wording of it and lives in
 * `src/copy/product.ts`, not in node state.
 */
export interface VerifyCheck {
  id: string;
  text: string;
  state: 'pass' | 'fail' | 'unproven' | 'pending';
}

/** One receipt in the receipts view. Attributes are rendered verbatim. */
export interface ReceiptSpan {
  id: string;
  /** Span name, e.g. `handshake.outcome`. */
  name: string;
  /** Who produced it and about whom, e.g. `Clinic → Laboratory A · ADMITTED`. */
  detail: string;
  /** Rendered duration, or an em dash for a span with no meaningful one. */
  duration: string;
  attributes?: { label: string; value: string; kind?: 'text' | 'identifier' | 'outcome' }[];
  /**
   * Where a refusal stopped, in words — `evidence could not be read` (SUP-1363).
   *
   * Its own field and not more of `detail`, which is the slot that truncates: a
   * stage appended there cost the row its `BLOCKED` at 1440, and the outcome is
   * the one word the line exists for. Absent on an admitted handshake, which
   * stopped nowhere, and on a receipt whose span carried no stage.
   */
  refusal?: string;
  /**
   * That this refusal was asked again, and what the asking ended in (SUP-1363).
   *
   * Absent on every receipt that was the last word about its peer — which is what
   * makes it readable as a mark on the ones that were not.
   */
  retried?: string;
  /**
   * The four checks of the handshake this receipt is the outcome of.
   *
   * Only ever this peer's own states, and absent when the screen does not have
   * them: a strip of four passes under a BLOCKED outcome would be this surface
   * asserting the opposite of the receipt it is drawn on (SUP-1312).
   */
  checks?: CheckState[];
}

export interface ReceiptGroup {
  /** The act these receipts belong to, in the narration's words. */
  title: string;
  spans: ReceiptSpan[];
}

/**
 * One editable part of the boundary sentence in the Organization Console.
 *
 * The sentence is the policy: every slot is a value from the signed Cedar set
 * (`CedarRule` in `session.ts`), and `source` names the rule it came out of so a
 * reader can line the sentence up with the text beside it.
 */
export interface BoundarySlot {
  id: string;
  value: string;
  /** `permit` slots read as what is allowed; `forbid` slots as what never leaves. */
  effect: 'permit' | 'forbid';
  /** Cedar `@id` of the rule this value lives in. */
  source: string;
}

/**
 * Everyone in the session: the organizations this node holds a pack entry for,
 * plus every peer it has actually spoken to. `live` is an open channel, which is
 * the only "is something happening with them" a node can honestly assert.
 *
 * A laboratory the pack names and the session has not contacted is one of them,
 * because the opening act draws it (SUP-1352) and the count under the title is a
 * count of the perimeters on the frame. It is not live, and its chip says so.
 *
 * It lives here rather than in the Session Room because two things count the
 * same people — the chips on the top bar and the subtitle under the title — and
 * two counts of one session would be two answers to one question.
 */
export function partiesOf(board: BoardState): { name: string; live: boolean }[] {
  const seen = new Map<string, { name: string; live: boolean }>();
  /* This node first, out of its own pack. An organization *card* waits for
     somebody else's verification, so counting only cards left the node that is
     on screen out of its own session: "Session s-clinic · 0 organizations"
     with the Clinic drawn beside it (SUP-1312). A node is live when a channel
     it opened or answered is open, which is the same claim its card would make
     and the only one it can make for itself. */
  if (board.self !== undefined) {
    const live = board.requester?.outcome === 'ADMITTED' || board.peers.some((peer) => peer.outcome === 'ADMITTED');
    seen.set(board.self.name, { name: board.self.name, live });
  }
  for (const node of board.organizations) seen.set(node.name, { name: node.name, live: node.channelEstablished });
  if (board.requester !== undefined) {
    seen.set(board.requester.peer.name, {
      name: board.requester.peer.name,
      live: board.requester.outcome === 'ADMITTED',
    });
  }
  for (const peer of board.peers) {
    seen.set(peer.peer.name, { name: peer.peer.name, live: peer.outcome === 'ADMITTED' });
  }
  return [...seen.values()];
}

/**
 * The node whose board this is, by name — the `from` side of every receipt row
 * it wrote (SUP-1417).
 *
 * `board.self` is what answers it, and answering it is what that field exists
 * for: it is the one claim a node makes about itself and it is there from the
 * session's first moment, before anybody has verified anybody. The perimeter is
 * not — it is drawn once the agent has read something or something has crossed —
 * and behind the perimeter the receipts screen used to fall back to
 * `organizations[0]`, the first card on the board. On a node whose session never
 * got past the handshake that is some *other* organization, and every row then
 * read `Clinic → Clinic` on Pharma's own board.
 *
 * An empty string where a board carries neither, because a name this screen
 * invented would be worse than an absence: the row renders the gap.
 */
export function nodeNameOf(board: BoardState): string {
  return board.self?.name ?? board.perimeter?.nodeName ?? '';
}
