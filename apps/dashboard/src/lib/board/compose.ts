import type {
  ApprovedPeer,
  HandshakeView,
  NodeSessionState,
  PeerVerdictView,
  PublicNodeStatus,
} from '@cohort-agent/schemas';

import { CHECK_ORDER, isLaboratory } from '@/lib/room';
import type {
  BoardAct,
  BoardState,
  CedarDiagnostic,
  CohortResultState,
  CrossingMessage,
  HandshakeStep,
  HandshakeStepId,
  NodeSummary,
  PassportScopeState,
  PeerHandshake,
  PerimeterState,
  PsiState,
  SelfSummary,
  StepState,
} from '@/lib/session';

/**
 * What the board is composed from: this node's own session and the public status
 * of the other organizations on screen.
 *
 * The asymmetry is the boundary. A node serves its own dashboard everything it
 * knows, the inside of its perimeter included; of anybody else it reads only the
 * reduced document that organization publishes. There is no path here that reads
 * another organization's perimeter, because nothing publishes one.
 */
export interface BoardSources {
  own: NodeSessionState;
  peers: readonly PublicNodeStatus[];
  /**
   * Hostnames in the order the organizations should appear, for the one frame
   * where two cards sit side by side. Hostnames not listed keep their source
   * order, after the listed ones.
   */
  order?: readonly string[];
}

/**
 * The approved design, rendered from live node state (SUP-1249).
 *
 * Two rules decide everything below, and both are the design's:
 *
 * **Every attestation claim on screen is somebody else's verification.** A node
 * cannot check its own evidence — it cannot fetch its own bundle over a channel
 * pinned to a leaf it also serves, and it has no second opinion about its own
 * digest — so a card is built from the verdict *another* node reached about the
 * organization it describes. The identity and the boundary on the card are the
 * organization's own signed pack and policy set, which is what that part of the
 * card claims; the three attestation badges are never self-reported. An
 * organization nobody has verified yet therefore has no card, rather than a card
 * with three unanswered claims on it.
 *
 * **Absence renders as absence.** Every optional section is present only when the
 * node that owns it reported it. Nothing here substitutes a default, keeps a
 * previous value, or derives a plausible one: a field with no live source is a
 * field the dashboard would be inventing, and `composeBoard` has no way to write
 * one.
 *
 * `act` is derived from the session and is not a slide index: if the session
 * stalls, the board stalls with it.
 */
export function composeBoard({ own, peers, order }: BoardSources): BoardState {
  const statuses = [own, ...peers];
  const verdicts = verdictIndex(statuses);

  const organizations = sortByOrder(
    statuses
      .map((status) =>
        nodeSummary(status, verdicts.get(status.identity.hostname), own.identity.hostname, {
          channelEstablished: isOnALiveChannel(status.identity.hostname, statuses, verdicts),
        }),
      )
      .filter((summary): summary is NodeSummary => summary !== null),
    order,
  );

  // The panel is "the laboratories this node asked". A peer that asked *this*
  // node is on an organization card, with the channel between them drawn; putting
  // it in the panel as well would read as a fourth laboratory.
  //
  // Which takes both halves of that peer, not only its inbound one: the Clinic
  // answers the sponsor over a session it opens in the other direction
  // (architecture 5.2a), so the sponsor is a peer this node both answered *and*
  // asked. The laboratories are the peers it only asked (SUP-1282).
  const asked = new Set(
    own.handshakes.filter((handshake) => handshake.direction === 'inbound').map((handshake) => handshake.peerHostname),
  );
  const handshakes = latestPerPeer(
    own.handshakes.filter((handshake) => handshake.direction === 'outbound' && !asked.has(handshake.peerHostname)),
  );
  // And the other side of that split: the organization that asked this one. The
  // Session Room draws it as a perimeter of its own (SUP-1312), which the audit
  // board never did, and it is the only party a node can place without knowing
  // anybody's role — a pack names its peers and not what they are.
  const inbound = latestPerPeer(own.handshakes.filter((handshake) => handshake.direction === 'inbound')).at(-1);
  const board: BoardState = {
    // The node's own pack, which is the one thing it can state about itself. It
    // is not an organization card: the card's claims are a peer's verification
    // of this node, and this is only its name, its version and its boundary.
    self: selfSummary(own),
    header: {
      sessionId: own.sessionId,
      startedAt: own.startedAt,
      // The clock on screen is the node's, read again on every poll.
      observedAt: own.observedAt,
      // One per organization on the board, each with the cloud build its digest
      // depends on: two identical digests are a fact about one API build, not a
      // mistake, and the label next to each is what says so (Q6).
      pinned: organizations.map((node) => ({
        name: node.name,
        digest: node.evidenceDigest,
        cloudBuild: node.cloudBuild,
      })),
    },
    act: 'organizations',
    organizations,
    peers: laboratoryColumn(
      own,
      asked,
      handshakes.map((handshake) => peerHandshake(handshake, statuses, verdicts, own)),
    ),
  };
  if (inbound !== undefined) board.requester = peerHandshake(inbound, statuses, verdicts, own);

  const perimeter = perimeterState(own);
  if (perimeter !== null) board.perimeter = perimeter;
  const psi = psiState(own);
  if (psi !== null) board.psi = psi;
  const passport = passportState(own);
  if (passport !== null) board.passport = passport;
  const result = resultState(own);
  if (result !== null) board.result = result;

  board.act = actOf(board, own);
  return board;
}

/**
 * Which act the session is in.
 *
 * Read from what has happened, latest first: a laboratory has been contacted, so
 * the question scene is over; a result has crossed, so the laboratories are. The
 * board has no control that advances it and no timer — the only way to reach the
 * next act is for the node to do the next thing.
 *
 * Two of these lines are SUP-1277's, and both are about an act no session could
 * reach:
 *
 * **A run in flight is an act.** The rounds of an intersection cross between the
 * handshake that admitted a laboratory and the result that comes out of it, so an
 * exchange panel drawn only beside the result could state nothing but `done`, and
 * a laboratory — which runs the protocol and is sent no answer — drew no panel at
 * all. It is derived from the run the node reports, which is itself read from the
 * `psi.run` receipt and, before that, from the `PsiRound` messages that crossed.
 *
 * **A `CohortResult` is the answer whichever way it crossed.** The organization
 * that computed it sends one and the organization that asked receives one, and
 * both are the same moment of the story. Read outbound only, a sponsor's board
 * stayed in the laboratory act for the rest of the session — `board.peers` only
 * ever grows — and the one act that would have shown it the answer it is holding
 * was unreachable. SUP-1284 reached the same act from the other end, by the result
 * document the sponsor composes; both lines stay, because they answer different
 * questions. A sponsor that holds a verdict has a `result` to render, and a node
 * that carried an answer across its boundary is past the laboratories whether or
 * not it is the side that gets to render one.
 *
 * The order is the storyboard's and the acts are ordered, not latched: each line
 * is the latest state the session has reached, and every role reaches its own last
 * one. A laboratory never asks, so its last act is the exchange; a sponsor never
 * runs the protocol, so it goes from the laboratories to the answer.
 */
function actOf(board: BoardState, own: NodeSessionState): BoardAct {
  if (board.verify !== undefined) return 'proof';
  // The answer, read two ways: the document the node holds (SUP-1284) and the message that crossed
  // its boundary in either direction (SUP-1277). The requester is the side the answer is *for* and
  // emits no `CohortResult` of its own, so the outbound crossing alone left the one board the whole
  // arc is addressed to stuck in an earlier act.
  if (board.result !== undefined) return 'result';
  if (own.crossings.some((crossing) => crossing.schema === 'CohortResult')) return 'result';
  if (board.psi !== undefined) return 'exchange';
  // A laboratory this node has actually asked, and never one its pack merely
  // names: the opening act draws the three the officer approved (SUP-1352), and
  // an act read off the column's length would report the laboratories act on a
  // session that had not sent a byte.
  if (board.peers.some((peer) => peer.approvedOnly !== true)) return 'labs';
  if (board.perimeter !== undefined) return 'question';
  return 'organizations';
}

/**
 * The laboratories column, in the order this node's own pack lists them.
 *
 * Two sources, one order. A peer this node has handshaked is that handshake; a
 * peer it has not is the pack entry alone, drawn with no outcome and the four
 * checks about to run (SUP-1352). The pack decides the order of both, so a
 * laboratory keeps its place on the screen when its handshake arrives instead of
 * jumping to the front of the column mid-session.
 *
 * Which pack entries are drawn is the one judgement here, and it is made from a
 * signed document rather than from a role a peer published about itself: the
 * officer's own `entities.json` gives each approved agent a role, and a column
 * labelled *Laboratory* draws the ones it calls laboratories. A peer the officer
 * named differently — the sponsor of this session, before it has asked — is not
 * a laboratory waiting to be asked, and drawing it as one would be the screen
 * inventing the one thing a node cannot know yet: who is about to ask it.
 *
 * The organization that **did** ask is excluded for a second reason as well: it
 * is drawn as a perimeter of its own on the other side of the frame, and a peer
 * on both sides of the room would read as two organizations.
 */
function laboratoryColumn(
  own: NodeSessionState,
  asked: ReadonlySet<string>,
  handshakes: readonly PeerHandshake[],
): PeerHandshake[] {
  const contacted = new Map(handshakes.map((peer) => [peer.peer.hostname, peer]));
  const column: PeerHandshake[] = [];
  for (const approved of own.approvedPeers) {
    const handshake = contacted.get(approved.hostname);
    if (handshake !== undefined) {
      column.push(handshake);
      contacted.delete(approved.hostname);
      continue;
    }
    if (asked.has(approved.hostname) || approved.hostname === own.identity.hostname) continue;
    if (!isLaboratory(approved.role ?? '')) continue;
    column.push(approvedPeer(approved));
  }
  // A handshake with a host the pack does not list cannot happen — a node
  // verifies against its pack before it connects — but a column built from the
  // pack alone would silently drop one if it did, and a handshake this node
  // performed is not something its own screen may leave out.
  return [...column, ...contacted.values()];
}

/**
 * A peer the pack approves and the session has not contacted.
 *
 * Its name, its role and the cloud build its evidence will come from — the three
 * things the officer signed — and nothing else. The digest is empty rather than
 * the approved one: this card states what a peer was observed attesting to, and
 * nothing has been observed. The three attestation claims are `false` for the
 * same reason the four checks are `pending`: none of them has been made.
 */
function approvedPeer(approved: ApprovedPeer): PeerHandshake {
  return {
    peer: {
      name: approved.displayName,
      role: approved.role ?? 'peer',
      hostname: approved.hostname,
      evidenceDigest: '',
      cloudBuild: approved.cloudBuild,
      signerHardwareBound: false,
      evidenceFresh: false,
      channelEstablished: false,
    },
    steps: CHECK_ORDER.map((id) => ({ id, state: 'pending' as const })),
    approvedOnly: true,
  };
}

/**
 * This node, as its own signed pack describes it.
 *
 * Every field is the node answering for itself — the identity in the pack and
 * the policy set it loaded — and none of them is an attestation claim, which is
 * why there is no verdict in it and no peer involved in building it.
 */
function selfSummary(own: NodeSessionState): SelfSummary {
  const summary: SelfSummary = {
    name: own.identity.displayName,
    role: own.identity.role,
    hostname: own.identity.hostname,
    evidenceDigest: own.identity.evidenceDigest,
    cloudBuild: own.identity.cloudBuild,
  };
  if (own.policy !== undefined) {
    summary.policyHash = own.policy.hash;
    summary.policyApprovedBy = own.policy.approvedBy;
    summary.rules = own.policy.rules.map((rule) => ({ id: rule.id, text: rule.text, effect: rule.effect }));
  }
  if (own.identity.dataset !== null) summary.dataset = own.identity.dataset;
  return summary;
}

/** A verdict and the node that reached it, which is what makes it a verification. */
interface AttributedVerdict {
  by: string;
  verdict: PeerVerdictView;
}

/** Every verdict anybody on the board published about a host. */
function verdictIndex(statuses: readonly PublicNodeStatus[]): Map<string, AttributedVerdict[]> {
  const index = new Map<string, AttributedVerdict[]>();
  for (const status of statuses) {
    for (const verdict of status.peerVerdicts) {
      const about = index.get(verdict.hostname) ?? [];
      about.push({ by: status.identity.hostname, verdict });
      index.set(verdict.hostname, about);
    }
  }
  return index;
}

/**
 * The verdict a card's claims are read from.
 *
 * The viewing node's own observation is preferred when it has one — the screen
 * belongs to that organization, and its own check is the one it can stand
 * behind. Otherwise the most recent verdict anybody published about the host.
 */
function claimVerdict(about: readonly AttributedVerdict[] | undefined, viewer: string): PeerVerdictView | undefined {
  if (about === undefined || about.length === 0) return undefined;
  const ordered = [...about].sort((left, right) => right.verdict.at.localeCompare(left.verdict.at));
  return (ordered.find((entry) => entry.by === viewer) ?? ordered[0])?.verdict;
}

/**
 * One organization's card.
 *
 * `null` when nobody has verified this organization yet: the card's three
 * attestation claims have no honest source until somebody has, and a card
 * without them is not the card the design approved.
 */
function nodeSummary(
  status: PublicNodeStatus,
  about: readonly AttributedVerdict[] | undefined,
  viewer: string,
  claims?: { channelEstablished: boolean },
): NodeSummary | null {
  const verdict = claimVerdict(about, viewer);
  if (verdict === undefined) return null;
  // The attested digest, not the self-reported one: what the card states is what
  // a peer observed this deployment attesting to.
  const digest = verdict.observedDigest;
  if (digest === undefined) return null;

  const summary: NodeSummary = {
    name: status.identity.displayName,
    role: status.identity.role,
    hostname: status.identity.hostname,
    evidenceDigest: digest,
    cloudBuild: verdict.cloudBuild ?? status.identity.cloudBuild,
    signerHardwareBound: verdict.signerHardwareBound === true,
    evidenceFresh: verdict.evidenceFresh === true,
    channelEstablished: claims?.channelEstablished ?? verdict.channelEstablished,
  };
  if (status.policy !== undefined) {
    summary.policyHash = status.policy.hash;
    summary.policyApprovedBy = status.policy.approvedBy;
    summary.rules = status.policy.rules.map((rule) => ({ id: rule.id, text: rule.text, effect: rule.effect }));
  }
  if (status.identity.dataset !== null) summary.dataset = status.identity.dataset;
  return summary;
}

/**
 * Whether this organization is party to a live pinned channel.
 *
 * Either side of a channel can say it has one, and only the side that opened it
 * can: a gate verifies a caller over a channel it opens for that check and closes
 * again, so a node that was called holds nothing afterwards. The card's claim is
 * "there is a pinned channel between this organization and another", which is
 * true if the organization reports one to a peer, or a peer reports one to it.
 */
function isOnALiveChannel(
  hostname: string,
  statuses: readonly PublicNodeStatus[],
  verdicts: Map<string, AttributedVerdict[]>,
): boolean {
  const toward = (verdicts.get(hostname) ?? []).some((entry) => entry.verdict.channelEstablished);
  const from = statuses
    .find((status) => status.identity.hostname === hostname)
    ?.peerVerdicts.some((verdict) => verdict.channelEstablished);
  return toward || from === true;
}

/**
 * A card for a peer the board does not subscribe to — a laboratory in the
 * handshake panel.
 *
 * Its name and its role come from the viewing organization's own signed pack and
 * entity set, where the officer approved who the peer is, what it is called and
 * what it is, rather than from the peer's own status page: a peer that was
 * blocked is exactly the peer whose self-description should not be the label on
 * the screen that blocked it. A peer the signed set says nothing about keeps the
 * bare `peer`, and the line under its name becomes the relation the protocol
 * told this node instead (`roleOf`).
 */
function peerCard(verdict: PeerVerdictView, own: NodeSessionState): NodeSummary {
  const approved = own.approvedPeers.find((peer) => peer.hostname === verdict.hostname);
  return {
    name: approved?.displayName ?? verdict.hostname,
    role: approved?.role ?? 'peer',
    hostname: verdict.hostname,
    evidenceDigest: verdict.observedDigest ?? '',
    cloudBuild: verdict.cloudBuild ?? approved?.cloudBuild ?? '',
    signerHardwareBound: verdict.signerHardwareBound === true,
    evidenceFresh: verdict.evidenceFresh === true,
    channelEstablished: verdict.channelEstablished,
  };
}

/** One handshake, its four steps and the panel its outcome earns. */
function peerHandshake(
  handshake: HandshakeView,
  statuses: readonly PublicNodeStatus[],
  verdicts: Map<string, AttributedVerdict[]>,
  own: NodeSessionState,
): PeerHandshake {
  const about = verdicts.get(handshake.peerHostname);
  const verdict = claimVerdict(about, own.identity.hostname);
  const published = statuses.find((status) => status.identity.hostname === handshake.peerHostname);
  const peer =
    (published === undefined ? null : nodeSummary(published, about, own.identity.hostname)) ??
    (verdict === undefined ? peerCard(bareVerdict(handshake.peerHostname), own) : peerCard(verdict, own));

  const result: PeerHandshake = {
    peer,
    steps: stepsOf(verdict, handshake),
  };
  // ERROR is never rendered as a decision (ADR-001 item 5): no badge, no colour,
  // and the step that failed carries the reason instead.
  if (handshake.outcome !== 'ERROR') result.outcome = handshake.outcome;
  if (handshake.spanId !== undefined) result.spanId = handshake.spanId;

  const diagnostic = cedarDiagnostic(handshake);
  if (diagnostic !== null) result.diagnostic = diagnostic;

  if (handshake.outcome === 'BLOCKED' && verdict?.observedDigest !== undefined) {
    const approved = verdict.approvedDigests?.[0];
    if (approved !== undefined) {
      // `diff` is deliberately absent: the changed line is a build fact and a node
      // cannot diff two images. The panel says so in one line, and a
      // reconstructed diff is the one thing this screen must not show.
      result.digestMismatch = { observed: verdict.observedDigest, approved };
    }
  }

  return result;
}

/** A hostname with no verdict yet — the handshake failed before anything was observed. */
function bareVerdict(hostname: string): PeerVerdictView {
  return { hostname, direction: 'outbound', outcome: 'ERROR', channelEstablished: false, at: '' };
}

/**
 * The four steps of the design, from the facts the receipts carry.
 *
 * A step is `pass` because the span that proves it exists, not because a later
 * step succeeded: the evidence was fetched (a TLS fingerprint was recorded), the
 * chain verified (the bundle's issue time was recorded), the digest matched one
 * the officer approved. The step a refusal was reached at is `fail` with the
 * verifier's own reason, and everything after it is `skipped`, which is the
 * claim the design makes — not "it failed" but "it was never reached".
 *
 * The seven attestation stages map onto three of the four steps: the identity
 * document, the key binding and the proof of possession continue the same chain
 * from the TEE root to the peer's keys, so a refusal there is reported against
 * the chain step. The storyboard's three outcomes stop at the digest step and the
 * boundary step, and those are exact.
 */
function stepsOf(verdict: PeerVerdictView | undefined, handshake: HandshakeView | undefined): HandshakeStep[] {
  const state: Record<HandshakeStepId, StepState> = {
    evidence: 'pending',
    chain: 'pending',
    digest: 'pending',
    boundary: 'pending',
  };
  const detail: Partial<Record<HandshakeStepId, string>> = {};

  if (verdict !== undefined) {
    if (verdict.tlsFingerprint !== undefined) state.evidence = 'pass';
    if (verdict.bundleIssuedAt !== undefined || verdict.evidenceFresh === true) state.chain = 'pass';
    if (verdict.observedDigest !== undefined && verdict.approvedDigests?.includes(verdict.observedDigest) === true) {
      state.digest = 'pass';
    }
    // A verdict with no outcome is a verification still running; its steps are
    // whatever has been observed, and nothing is marked failed.
    if (verdict.outcome !== undefined && verdict.outcome !== 'VERIFIED' && verdict.stage !== undefined) {
      const failed = stepOfStage(verdict.stage);
      state[failed] = 'fail';
      if (verdict.reason !== undefined) detail[failed] = verdict.reason;
    }
  }

  if (handshake !== undefined) {
    if (handshake.outcome === 'ADMITTED') {
      state.evidence = 'pass';
      state.chain = 'pass';
      state.digest = 'pass';
      state.boundary = 'pass';
    } else if (handshake.outcome === 'DECLINED') {
      // Cedar is only reached once attestation passed, so a DECLINED is also the
      // record of the three steps before it.
      state.evidence = 'pass';
      state.chain = 'pass';
      state.digest = 'pass';
      state.boundary = 'fail';
      detail.boundary = handshake.reason;
    } else if (handshake.stage.startsWith('attestation.')) {
      const failed = stepOfStage(handshake.stage);
      state[failed] = 'fail';
      detail[failed] = handshake.reason;
    } else if (handshake.outcome === 'ERROR') {
      state.boundary = 'fail';
      detail.boundary = handshake.reason;
    } else if (Object.hasOwn(STEP_OF_STAGE, handshake.stage)) {
      /* The same refusal in the verifier's own spelling. Both halves of a handshake
         write an outcome and they name the stage differently — the node writes
         `attestation.identity` and the verifier writes `identity` — and a row off the
         second one used to match no branch at all, so a BLOCKED receipt drew four
         checks all reading "not started" (SUP-1417). `hasOwn` rather than a lookup,
         for the reason `refusalStageOf` uses it: the stage comes off a document the
         node served, and `constructor` must not read as a check. */
      const failed = stepOfStage(handshake.stage);
      state[failed] = 'fail';
      detail[failed] = handshake.reason;
    }
  }

  const order: HandshakeStepId[] = ['evidence', 'chain', 'digest', 'boundary'];
  const failedAt = order.findIndex((id) => state[id] === 'fail');
  if (failedAt >= 0) {
    for (const id of order.slice(failedAt + 1)) {
      if (state[id] !== 'pass') state[id] = 'skipped';
    }
  } else if (handshake?.outcome === undefined) {
    // Nothing has failed and nothing has concluded: the next step is the one the
    // node is working on.
    const next = order.find((id) => state[id] === 'pending');
    if (next !== undefined) state[next] = 'active';
  }

  return order.map((id) => {
    const step: HandshakeStep = { id, state: state[id] };
    const line = detail[id];
    if (line !== undefined && state[id] === 'fail') step.detail = line;
    return step;
  });
}

/**
 * The step a refusal is reported against.
 *
 * A stage arrives in either spelling: bare, as the verifier wrote it on its own
 * span (`digest`), or prefixed, as the node's outcome carries it
 * (`attestation.digest`). They are the same stage, and a screen that read one of
 * them as "unrecognised" would attribute a digest refusal to the first step.
 */
function stepOfStage(stage: string): HandshakeStepId {
  const bare = stage.startsWith('attestation.') ? stage.slice('attestation.'.length) : stage;
  return STEP_OF_STAGE[bare] ?? 'evidence';
}

const STEP_OF_STAGE: Record<string, HandshakeStepId> = {
  'pre-check': 'evidence',
  'tls-pin': 'evidence',
  evidence: 'chain',
  digest: 'digest',
  identity: 'chain',
  'key-binding': 'chain',
  proof: 'chain',
};

/** The Cedar diagnostics behind a DECLINED, as the engine returned them. */
function cedarDiagnostic(handshake: HandshakeView): CedarDiagnostic | null {
  if (handshake.outcome !== 'DECLINED' || handshake.cedar === undefined) return null;
  const diagnostic: CedarDiagnostic = {
    decision: false,
    // The engine's own line, carried as the reason of the outcome it decided.
    reason: handshake.reason,
    policyIds: handshake.cedar.policyIds,
    engineVersion: handshake.cedar.engineVersion,
  };
  if (handshake.counterProposal !== undefined) diagnostic.counterProposal = handshake.counterProposal;
  return diagnostic;
}

/** The perimeter of the viewing node. Nobody else publishes one. */
function perimeterState(own: NodeSessionState): PerimeterState | null {
  const crossing: CrossingMessage[] = own.crossings.map((message) => {
    const mapped: CrossingMessage = {
      direction: message.direction,
      schema: message.schema,
      hash: message.hash,
      summary: message.summary,
    };
    if (message.k !== undefined) mapped.k = message.k;
    if (message.width !== undefined) mapped.width = message.width;
    return mapped;
  });

  if (own.perimeter === undefined) {
    // A boundary that has been crossed is a perimeter worth drawing even before
    // the agent has read anything; an empty one is not.
    if (crossing.length === 0) return null;
    return {
      nodeName: own.identity.displayName,
      nodeHostname: own.identity.hostname,
      inside: [],
      crossing,
    };
  }

  const state: PerimeterState = {
    nodeName: own.identity.displayName,
    nodeHostname: own.identity.hostname,
    inside: own.perimeter.inside.map((item) => ({ kind: item.kind, label: item.label, count: item.count })),
    crossing,
  };
  if (own.perimeter.agentConclusion !== undefined) state.agentConclusion = own.perimeter.agentConclusion;
  if (own.perimeter.modelCall !== undefined) state.modelCall = own.perimeter.modelCall;
  return state;
}

/**
 * The PSI panel.
 *
 * The exchange is public — protocol, rounds, this side's bucket, the result's
 * hash — and the **cardinality is not**: it comes from the viewing node's own
 * perimeter, because `psi.run` records the result's hash and not the number
 * (architecture 5.4). A peer's status page therefore cannot put a count on this
 * screen, and the panel shows the exchange without one.
 *
 * `peerSizeBucket` stays unset: a peer's input size is on that peer's own
 * `psi.run` receipt, which this board does not read. The panel renders the
 * absence, and the note under it already says sizes are inferable from message
 * lengths rather than hidden.
 */
function psiState(own: NodeSessionState): PsiState | null {
  if (own.psi === undefined) return null;
  const state: PsiState = {
    status: own.psi.status,
    protocol: own.psi.protocol,
    round: own.psi.rounds.completed,
    totalRounds: own.psi.rounds.total,
  };
  if (own.psi.libraryVersion !== undefined) state.libraryVersion = own.psi.libraryVersion;
  if (own.psi.side !== undefined) state.side = own.psi.side;
  if (own.psi.selfSizeBucket !== undefined) state.selfSizeBucket = own.psi.selfSizeBucket;
  if (own.perimeter?.psiMatches !== undefined) state.matches = own.perimeter.psiMatches;
  if (own.psi.resultHash !== undefined) state.resultHash = own.psi.resultHash;
  return state;
}

/**
 * The answer, from the `CohortResult` that crossed this node's boundary.
 *
 * The node records the message the egress gateway produced — on the side that released it and on
 * the side that received it — so the range on screen is the range that crossed and nothing here
 * computes one. There is no path from the exact count to this card: the count is inside the
 * perimeter, the gateway is the one thing that bounds it, and a board that banded it again could
 * put a number on screen the receipt does not carry.
 *
 * `null` until a result has crossed, which is what keeps the result act out of a session that has
 * not produced one.
 */
function resultState(own: NodeSessionState): CohortResultState | null {
  const crossed = own.perimeter?.cohortResult;
  if (crossed === undefined) return null;
  const state: CohortResultState = {
    cohortSize: { ...crossed.cohortSize },
    provenance: {
      policyHash: crossed.provenance.policyHash,
      receiptSpanIds: [...crossed.provenance.receiptSpanIds],
    },
  };
  if (crossed.provenance.psiResultHash !== undefined) {
    state.provenance.psiResultHash = crossed.provenance.psiResultHash;
  }
  const main = mainDropoutFactor(crossed.dropoutFactor);
  if (main !== undefined) state.dropoutFactor = main;
  return state;
}

/**
 * The card names one dropout factor and calls it the main one, so the main one is what it is
 * handed: the criterion that removed the largest share of the candidates still standing.
 *
 * Chosen by share and not by position. The message lists the factors in the order the agent
 * evaluated its criteria, which is the order of the study brief — so taking the first would call
 * whichever criterion happened to be written first "the main dropout factor", which is a claim
 * about the cohort that nothing measured.
 */
function mainDropoutFactor(
  factors: readonly { criterionId: string; share: { low: number; high: number } }[],
): CohortResultState['dropoutFactor'] {
  const main = [...factors].sort(
    (left, right) => right.share.high - left.share.high || right.share.low - left.share.low,
  )[0];
  return main === undefined
    ? undefined
    : { criterionId: main.criterionId, share: { low: main.share.low, high: main.share.high } };
}

function passportState(own: NodeSessionState): PassportScopeState | null {
  if (own.passport === undefined) return null;
  const state: PassportScopeState = {
    depth: own.passport.depth,
    maxDepth: own.passport.maxDepth,
    issuer: own.passport.issuer,
    audience: own.passport.audience,
    jti: own.passport.jti,
    expiresAt: own.passport.expiresAt,
    scope: own.passport.scope,
  };
  if (own.passport.parentScope !== undefined) state.parentScope = own.passport.parentScope;
  return state;
}

/** One card per peer: the latest handshake, because a card states where things stand. */
function latestPerPeer(handshakes: readonly HandshakeView[]): HandshakeView[] {
  const byPeer = new Map<string, HandshakeView>();
  for (const handshake of [...handshakes].sort((left, right) => left.at.localeCompare(right.at))) {
    byPeer.set(handshake.peerHostname, handshake);
  }
  return [...byPeer.values()];
}

function sortByOrder(nodes: readonly NodeSummary[], order: readonly string[] | undefined): NodeSummary[] {
  if (order === undefined || order.length === 0) return [...nodes];
  const rank = new Map(order.map((hostname, index) => [hostname, index]));
  return [...nodes].sort(
    (left, right) =>
      (rank.get(left.hostname) ?? order.length) - (rank.get(right.hostname) ?? order.length) ||
      nodes.indexOf(left) - nodes.indexOf(right),
  );
}
