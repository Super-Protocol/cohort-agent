/**
 * FIXTURE DATA for the product surface of SUP-1309 — stories and the design
 * check only, never a deployment. The rules of `src/fixtures/session.ts` apply
 * unchanged: every value is made up, nothing here is a real digest, hash or
 * count, and no story may introduce a value a node could not produce itself.
 *
 * What this file adds to the board fixtures is the requester seen as a peer. A
 * node knows its own inside and every other organization from the outside, so
 * the clinic's screen has a `PeerHandshake` for the sponsor exactly as it has
 * one for each laboratory — the audit board never needed it because it never
 * drew the sponsor as a perimeter.
 */

import type { SessionSummary as SessionSummaryView } from '@cohort-agent/schemas';

import type { PeerRow } from '@/lib/product/compose';
import {
  type ActId,
  type BoundarySlot,
  CHECK_ORDER,
  isLaboratory,
  type ReceiptGroup,
  type SessionEvent,
  type SessionReceipt,
  type SessionSummary,
  sessionEventsOf,
  type VerifyCheck,
} from '@/lib/room';
import type { BoardState, PeerHandshake } from '@/lib/session';
import {
  admittedPeer,
  blockedPeer,
  boardExchange,
  boardLabs,
  boardQuestion,
  boardResult,
  declinedPeer,
  labC,
  longTextClinic,
  passport,
  perimeterQuestion,
  pharma,
  resultSuppressed,
} from './session';

/** The sponsor, as the clinic sees it: four checks passed, channel open. */
export const requesterPeer: PeerHandshake = {
  peer: pharma,
  steps: [
    { id: 'evidence', state: 'pass' },
    { id: 'chain', state: 'pass' },
    { id: 'digest', state: 'pass' },
    { id: 'boundary', state: 'pass' },
  ],
  outcome: 'ADMITTED',
  spanId: '0b77c412',
};

/**
 * The two BLOCKED cases that are not a version mismatch.
 *
 * They exist because the outcome sentence is keyed on the check that stopped
 * the handshake: without them the story could not show that a peer blocked at
 * the proof does not read "running an unapproved version".
 */
export const blockedAtEvidence: PeerHandshake = {
  peer: labC,
  steps: [
    { id: 'evidence', state: 'fail', detail: 'bundle older than the maximum age' },
    { id: 'chain', state: 'skipped' },
    { id: 'digest', state: 'skipped' },
    { id: 'boundary', state: 'skipped' },
  ],
  outcome: 'BLOCKED',
  spanId: '7d02ac19',
};

export const blockedAtChain: PeerHandshake = {
  peer: labC,
  steps: [
    { id: 'evidence', state: 'pass' },
    { id: 'chain', state: 'fail', detail: 'no path to a pinned root' },
    { id: 'digest', state: 'skipped' },
    { id: 'boundary', state: 'skipped' },
  ],
  outcome: 'BLOCKED',
  spanId: '31b9e740',
};

/**
 * The clinic's own screen: the sponsor as the organization that **asked**, and
 * the laboratories as the ones it asked.
 *
 * That split is the board's own (`BoardState.requester` / `BoardState.peers`)
 * and it is the protocol's: a node knows who asked it and who it asked, and
 * knows a peer's role only if that peer published one.
 */
const withRequester = (board: BoardState): BoardState => ({
  ...board,
  requester: requesterPeer,
  peers: board.peers.filter((peer) => isLaboratory(peer.peer.role)),
});

/**
 * The first moment of a session, as `main` draws it today.
 *
 * The node has written `policy.loaded` and nothing else: no handshake has come
 * in, so there is no requester, and it has asked nobody. Both side columns are
 * therefore empty, and at 1920 × 1080 that is two thirds of the frame
 * (`product-1-opening.png`, SUP-1334). The design had no story for this act,
 * which is why it reached the camera unexamined.
 *
 * Since SUP-1352 a node whose pack names laboratories draws them here, which is
 * `roomOpeningWithPack` below. This frame is what is left when the pack names
 * none — a laboratory's own screen, which asks nobody — and it stays a story
 * because that deployment is one this application supports.
 */
export const roomOpening: BoardState = {
  ...boardQuestion,
  act: 'organizations',
  perimeter: { ...perimeterQuestion, inside: [], crossing: [], agentConclusion: undefined, modelCall: undefined },
  peers: [],
};

/**
 * The same moment, with the peers the node's own pack names.
 *
 * Half (1) of the opening act, the Developer's wiring (SUP-1352), built: the
 * board composes exactly this from a real node. It is not a new frame — it is
 * the frame `roomQuestion` already draws, three laboratories with no outcome and
 * four checks about to run, which is the state `PeerPerimeter` was built for in
 * SUP-1309. The node knows these three before it has contacted any of them,
 * because its own officer-signed pack names them, the signed entity set says
 * which of its peers are laboratories, and the console already puts the same
 * list on screen under "Who may ask".
 *
 * The left column is empty here as in every pre-handshake state, and since
 * SUP-1353 the band gives its width away: see `roomOpeningSponsorArrived` for
 * the frame the handshake animates into.
 */
export const roomOpeningWithPack: BoardState = {
  ...roomOpening,
  peers: [admittedPeer, declinedPeer, blockedPeer].map(notContactedYet),
};

/**
 * The instant the inbound handshake lands, still in the opening act.
 *
 * The sponsor exists now — four checks passed, channel open — so the left-hand
 * column and its lane take their width back and the band animates into the
 * opening act's own `26 / 52 / 25`. The act has not moved on: the node's agent
 * has not started, nothing has crossed, and the only difference from
 * `roomOpeningWithPack` is that somebody asked.
 */
export const roomOpeningSponsorArrived: BoardState = withRequester(roomOpeningWithPack);

/**
 * A laboratory the pack names and the session has not contacted, exactly as
 * `composeBoard` builds one: four checks still ahead of it, no outcome and no
 * observation (SUP-1352).
 */
function notContactedYet(peer: PeerHandshake): PeerHandshake {
  return {
    peer: peer.peer,
    steps: CHECK_ORDER.map((id) => ({ id, state: 'pending' as const })),
    approvedOnly: true,
  };
}

/** The clinic's own screen, act by act. */
export const roomQuestion: BoardState = withRequester({
  ...boardQuestion,
  /* The passport arrives with the first typed message, so it exists from the
     act the agent starts working in — not only once a laboratory is involved. */
  passport,
  peers: [admittedPeer, declinedPeer, blockedPeer].map(notContactedYet),
});

/**
 * By the laboratory act the clinic has put the same proposal to all three, so
 * its perimeter carries one outbound `LabRequest` per laboratory alongside the
 * criteria that came in. The audit board never drew this because it never drew
 * the clinic's own outbox mid-run.
 */
const perimeterLaboratories = boardQuestion.perimeter
  ? {
      ...boardQuestion.perimeter,
      crossing: [
        ...boardQuestion.perimeter.crossing,
        {
          direction: 'out' as const,
          schema: 'LabRequest',
          hash: 'b48c01f7d6a92e35',
          summary: 'One per laboratory, in pack order. One attribute class, no records.',
        },
      ],
    }
  : undefined;

export const roomLaboratories: BoardState = withRequester({
  ...boardLabs,
  perimeter: perimeterLaboratories,
  passport,
});
export const roomExchange: BoardState = withRequester(boardExchange);
export const roomAnswer: BoardState = withRequester(boardResult);

/** The same answer, suppressed: a legitimate verdict, not an error state. */
export const roomAnswerSuppressed: BoardState = { ...roomAnswer, result: resultSuppressed };

/** Longest plausible strings in every slot that takes one. */
export const roomLongText: BoardState = {
  ...roomAnswer,
  organizations: [pharma, longTextClinic],
  perimeter: roomAnswer.perimeter
    ? {
        ...roomAnswer.perimeter,
        nodeName: longTextClinic.name,
        agentConclusion:
          'Biomarker X presence is not recorded anywhere in these discharge notes, and the candidate table cannot be completed without a laboratory that holds the assay results for this attribute class.',
      }
    : undefined,
};

/* ------------------------------------------------------------------ timeline */

/**
 * The clinic's own receipts, in the order it wrote them.
 *
 * Span names are the ones in `packages/receipts/src/attributes.ts` and nothing
 * else: there is no `psi.round` receipt (a round is an `egress.message` carrying
 * a `PsiRound`, and `psi.run` is written once when the run is over), and no
 * `agent.records.read` (what the agent read is the `agent.notes_read` attribute
 * on `agent.model.call`). A fixture that invented a span would be a story
 * rehearsing a screen the node cannot drive.
 */
const repeat = (times: number, make: (index: number) => SessionReceipt): SessionReceipt[] =>
  Array.from({ length: times }, (_, index) => make(index));

export const sessionReceipts: SessionReceipt[] = [
  { spanId: 'a1', name: 'policy.loaded', at: '2026-12-28T20:39:01Z' },
  { spanId: 'a2', name: 'handshake.peer.tls', at: '2026-12-28T20:39:02Z', peer: 'Pharma' },
  { spanId: 'a3', name: 'handshake.peer.evidence', at: '2026-12-28T20:39:03Z', peer: 'Pharma' },
  { spanId: 'a4', name: 'handshake.outcome', at: '2026-12-28T20:39:04Z', peer: 'Pharma', outcome: 'ADMITTED' },
  {
    spanId: 'a5',
    name: 'egress.message',
    at: '2026-12-28T20:39:12Z',
    peer: 'Pharma',
    schema: 'CohortCriteria',
    direction: 'in',
  },
  { spanId: 'a6', name: 'agent.plan', at: '2026-12-28T20:40:58Z' },
  ...repeat(3, (index) => ({ spanId: `b${index}`, name: 'agent.tool.call', at: `2026-12-28T20:41:0${index}Z` })),
  ...repeat(86, (index) => ({ spanId: `c${index}`, name: 'agent.model.call', at: '2026-12-28T20:41:02Z' })),
  { spanId: 'a7', name: 'agent.conclusion', at: '2026-12-28T20:41:03Z' },
  { spanId: 'a8', name: 'handshake.outcome', at: '2026-12-28T20:41:48Z', peer: 'Lab A', outcome: 'ADMITTED' },
  { spanId: 'a9', name: 'handshake.outcome', at: '2026-12-28T20:41:49Z', peer: 'Lab B', outcome: 'DECLINED' },
  { spanId: 'a10', name: 'handshake.outcome', at: '2026-12-28T20:41:50Z', peer: 'Lab C', outcome: 'BLOCKED' },
  {
    spanId: 'a11',
    name: 'egress.message',
    at: '2026-12-28T20:42:10Z',
    peer: 'Lab A',
    schema: 'LabRequest',
    direction: 'out',
  },
  {
    spanId: 'a12',
    name: 'egress.message',
    at: '2026-12-28T20:43:10Z',
    peer: 'Lab A',
    schema: 'PsiRound',
    direction: 'out',
  },
  {
    spanId: 'a13',
    name: 'egress.message',
    at: '2026-12-28T20:43:14Z',
    peer: 'Lab A',
    schema: 'PsiRound',
    direction: 'out',
  },
  { spanId: 'a14', name: 'psi.run', at: '2026-12-28T20:43:18Z', peer: 'Lab A' },
  {
    spanId: 'a15',
    name: 'egress.message',
    at: '2026-12-28T20:43:40Z',
    peer: 'Pharma',
    schema: 'CohortResult',
    direction: 'out',
  },
];

/** The receipts a session had written by the time it reached `act`. */
export function receiptsAt(act: ActId): SessionReceipt[] {
  const last: Record<ActId, string> = {
    opening: 'a4',
    question: 'a7',
    laboratories: 'a10',
    exchange: 'a14',
    answer: 'a15',
    proof: 'a15',
  };
  const index = sessionReceipts.findIndex((receipt) => receipt.spanId === last[act]);
  return sessionReceipts.slice(0, index + 1);
}

/** The rail as the Session Room renders it, at the act the board is in. */
export const eventsAt = (act: ActId): SessionEvent[] => sessionEventsOf(receiptsAt(act), act);

/** A session that has only just opened: one receipt written, five acts ahead. */
export const eventsEarly = sessionEventsOf(sessionReceipts.slice(0, 1), 'opening');

/** A span name this release has no sentence for: rendered raw, never guessed. */
export const eventsUnknownSpan = sessionEventsOf(
  [...receiptsAt('question'), { spanId: 'z1', name: 'agent.rehearsal', at: '2026-12-28T20:41:05Z' }],
  'question',
);

/* ------------------------------------------------------------------- console */

export const boundarySlots: BoundarySlot[] = [
  { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'classes', value: 'diagnosis, biomarker, demographics', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'raw', value: 'Raw records', effect: 'forbid', source: 'clinic-no-raw-records' },
  { id: 'free-text', value: 'free text', effect: 'forbid', source: 'clinic-no-free-text' },
];

/**
 * The clinic's own `boundary.cedar`, byte for byte.
 *
 * Copied from `policies/clinic/boundary.cedar` rather than trimmed to the
 * rules: a node serves the file the officer signed, comments and annotations
 * included, and a fixture that served a tidier one was a story rehearsing a
 * pane shorter than the product's (SUP-1337).
 */
export const cedarSource = `// Boundary of clinic, approved by its privacy officer.
//
// The exchange request is the Cedar request *context*; the entities are the
// slow-changing facts this organization holds about itself and its approved
// peers. Only a genuine Deny here is DECLINED — a pre-check or an engine failure
// is an ERROR and never reaches a screen as a privacy decision (ADR-003 item 4).
//
// Every policy carries an @summary("…") annotation: the officer's own reading of
// the rule, which is the line the dashboard renders (SUP-1249). It is part of the
// Cedar AST, so it travels under the same meaning hash as the rule it describes.

@id("clinic-aggregates")
@summary("Release aggregates and ranges when the sample is at least 10 people, and only over the agreed attribute classes.")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "aggregate" || context.outputKind == "range"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

// Running the protocol is a boundary crossing of its own, so it is a policy
// decision of its own (SUP-1274). \`psi-cardinality\` enters a session's scope
// only on an ALLOW here, on both sides: the client before round 1 leaves and
// the responder before it prepares its half. Without this policy the exchange
// is admitted and the run is not, which is DECLINED with no round emitted.

@id("clinic-psi-run")
@summary("Run a private set intersection over the agreed attribute classes when the sample is at least 10 people, and learn nothing from it but a count.")
permit (
  principal,
  action == Cohort::Action::"RunPsi",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "psi-cardinality"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
@summary("Never release a raw record.")
forbid (principal, action, resource) when { context.rawRecords };

@id("clinic-no-free-text")
@summary("Never release free text.")
forbid (principal, action, resource) when { context.freeText };

// The passport scope, as policy. Present in every organization's set, so that
// "the engine returned no matching permit" is true of the counter-proposal leg
// too and \`verify\` can replay it (ADR-003 item 5).

@id("within-passport-ceiling")
@summary("Never act above the maximum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize > context.passportKMax };

@id("within-passport-floor")
@summary("Never act below the minimum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };`;

/**
 * The signed set as `GET /internal/console/boundary` serves it: one entry per
 * `.cedar` file, under the name the officer signed it under.
 */
export const policyFiles = [{ file: 'boundary.cedar', text: cedarSource }];

/**
 * The peers table, as the officer-signed pack gives it — one row per approved
 * peer, with this node's own observation where it has one.
 */
export const peerRows: PeerRow[] = [
  {
    name: 'Pharma',
    request: 'range over diagnosis, biomarker, groups of 10+',
    digest: '7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
    outcome: 'ADMITTED',
  },
  {
    name: 'Lab A',
    request: 'range over biomarker, groups of 10+',
    digest: '7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
    outcome: 'ADMITTED',
  },
  {
    name: 'Lab B',
    digest: '7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
    outcome: 'DECLINED',
  },
  {
    name: 'Lab C',
    digest: '4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63',
    mismatch: true,
    outcome: 'BLOCKED',
  },
  /** Approved by the officer and never asked: no decision, no observation. */
  { name: 'Lab D', digest: '7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4' },
];

export const sessions: SessionSummary[] = [
  {
    id: '3f1c7a9b4e2d6058',
    participants: ['Pharma', 'Clinic', 'Lab A', 'Lab B', 'Lab C'],
    end: 'range',
    outcomes: { admitted: 2, declined: 1, blocked: 1 },
    verdict: 'VERIFIED',
    startedAt: '28 Dec 2026, 20:39 UTC',
    duration: '4 m 38 s',
  },
  {
    id: '9d04b1c62e7a3f85',
    participants: ['Pharma', 'Clinic', 'Lab B'],
    end: 'suppressed',
    outcomes: { admitted: 2, declined: 0, blocked: 0 },
    verdict: 'VERIFIED',
    startedAt: '27 Dec 2026, 11:02 UTC',
    duration: '1 m 12 s',
  },
  {
    id: 'c7e2a05b93d16f4a',
    participants: ['Pharma', 'Clinic', 'Lab C'],
    end: 'none',
    outcomes: { admitted: 1, declined: 0, blocked: 1 },
    verdict: 'INCOMPLETE',
    startedAt: '27 Dec 2026, 09:48 UTC',
    duration: '0 m 41 s',
  },
];

/**
 * The same three sessions as the node serves them, before anything is rendered.
 *
 * `sessions` above is the list a screen draws — a formatted start, a rendered
 * duration, a verdict that is the `verify` report's. This is the document those
 * come out of (`sessionSummarySchema`), which is what a `ProductState` carries:
 * instants, the counts the node wrote, what is open under each session and
 * whether a stop of it is one the node would carry out (ADR-010 §5.1). Keeping
 * both is the point — a fixture that stood for the document *and* the rendering
 * is a fixture that cannot show `sessionSummariesOf` doing anything.
 */
export const nodeSessions: SessionSummaryView[] = [
  {
    id: '3f1c7a9b4e2d6058',
    participants: ['Pharma', 'Clinic', 'Lab A', 'Lab B', 'Lab C'],
    end: 'range',
    outcomes: { admitted: 2, declined: 1, blocked: 1 },
    startedAt: '2026-12-28T20:39:04.000Z',
    endedAt: '2026-12-28T20:43:42.000Z',
    open: { agreements: 0, gateSessions: 0 },
    stoppable: true,
  },
  {
    id: '9d04b1c62e7a3f85',
    participants: ['Pharma', 'Clinic', 'Lab B'],
    end: 'suppressed',
    outcomes: { admitted: 2, declined: 0, blocked: 0 },
    startedAt: '2026-12-27T11:02:11.000Z',
    endedAt: '2026-12-27T11:03:23.000Z',
    open: { agreements: 0, gateSessions: 0 },
    stoppable: true,
  },
  {
    id: 'c7e2a05b93d16f4a',
    participants: ['Pharma', 'Clinic', 'Lab C'],
    end: 'none',
    outcomes: { admitted: 1, declined: 0, blocked: 1 },
    startedAt: '2026-12-27T09:48:30.000Z',
    open: { agreements: 2, gateSessions: 1 },
    stoppable: true,
  },
];

/* ------------------------------------------------------------------ receipts */

export const verifyChecks: VerifyCheck[] = [
  { id: 'manifest', text: 'Every file in the bundle is the one the manifest names', state: 'pass' },
  { id: 'evidence', text: 'Each node’s proof chains to a root pinned before the session', state: 'pass' },
  { id: 'identity', text: 'Each node is the identity its peers observed, not the one it claimed', state: 'pass' },
  { id: 'signatures', text: 'Every receipt is signed by the node that produced it', state: 'pass' },
  { id: 'cedar', text: 'Every boundary decision replays to the same answer', state: 'pass' },
  { id: 'passports', text: 'Each passport chain narrows and never widens', state: 'pass' },
  { id: 'messages', text: 'Every message that crossed carries no record and matches its schema', state: 'pass' },
  { id: 'psi', text: 'The sealed count came out of the protocol it names', state: 'pass' },
  { id: 'model', text: 'The model endpoint was verified before the first call', state: 'pass' },
  { id: 'laboratories', text: 'All three laboratory outcomes are present, each with its reason', state: 'pass' },
];

export const verifyChecksIncomplete: VerifyCheck[] = verifyChecks.map((check) =>
  check.id === 'psi' ? { ...check, state: 'unproven' } : check,
);

/**
 * The handshakes of the 2026-12-30 recording, as the clinic wrote them (SUP-1363).
 *
 * The stand's gateway intermittently refused the evidence read and SUP-1285's
 * retry asked again, so each attempt wrote **two** `handshake.outcome` receipts —
 * the peer verifier's own refusal, with the bare stage, and the node's outcome
 * with the prefixed one — and the screen opened on a wall of `BLOCKED` above a
 * laboratory the same screen reported ADMITTED. Every count here is the
 * recording's: three asks for Laboratory A, and a Laboratory C whose asking ended
 * at the version check rather than at the evidence read.
 *
 * It is a receipt **stream**, not a `ReceiptGroup[]`, because the defect is in
 * the composition: a fixture of finished rows would rehearse the fix instead of
 * exercising it (`receiptGroupsOf`).
 */
export const retriedSessionReceipts: SessionReceipt[] = [
  /* One attempt is two receipts and the order of the pair is not fixed: both are
     written in the same microsecond and the stream breaks the tie by span id, so
     Laboratory A's pairs land prefixed-first on the recording and Laboratory C's
     land bare-first. The fixture carries both orders, because a rule that reads
     the last receipt as the last word is only wrong in one of them. */
  ...attempt(0, 'Laboratory A', '15:25:40', 'tls-pin', 'prefixed-first'),
  ...attempt(1, 'Laboratory A', '15:25:45', 'tls-pin', 'prefixed-first'),
  ...attempt(2, 'Laboratory A', '15:25:50', 'tls-pin', 'prefixed-first'),
  {
    spanId: 'r3',
    name: 'handshake.outcome',
    at: '2026-12-30T15:25:58Z',
    peer: 'Laboratory A',
    outcome: 'ADMITTED',
    stage: 'boundary.admitted',
  },
  ...attempt(4, 'Laboratory C', '15:26:03', 'tls-pin', 'bare-first'),
  ...attempt(5, 'Laboratory C', '15:26:08', 'tls-pin', 'bare-first'),
  /* The attempt the arc is built on: the evidence was read this time and the
     version it attests to is one nobody approved. Two receipts, like every other
     attempt — the shape that hid SUP-1363's first rule, which marked the first
     of them as "asked again" about its own twin. */
  ...attempt(6, 'Laboratory C', '15:26:39', 'digest', 'bare-first'),
];

/**
 * One handshake attempt, as the two halves of a handshake record a refusal.
 *
 * The peer verifier writes its own `handshake.outcome` with the bare stage and
 * the node writes one with the prefixed name; `order` is which of them the
 * stream's tie-break put first.
 */
function attempt(
  index: number,
  peer: string,
  at: string,
  stage: string,
  order: 'bare-first' | 'prefixed-first',
): SessionReceipt[] {
  const base = { name: 'handshake.outcome', at: `2026-12-30T${at}Z`, peer, outcome: 'BLOCKED' } as const;
  const bare = { ...base, spanId: `r${index}-verifier`, stage };
  const prefixed = { ...base, spanId: `r${index}-node`, stage: `attestation.${stage}` };
  return order === 'bare-first' ? [bare, prefixed] : [prefixed, bare];
}

export const receiptGroups: ReceiptGroup[] = [
  {
    title: 'The four checks',
    spans: [
      { id: 's1', name: 'handshake.peer.tls', detail: 'Clinic → Lab A · channel pinned', duration: '41 ms' },
      { id: 's2', name: 'handshake.peer.evidence', detail: 'Clinic → Lab A · proof verified', duration: '312 ms' },
      { id: 's3', name: 'handshake.peer.digest', detail: 'Clinic → Lab A · version approved', duration: '2 ms' },
      { id: 's4', name: 'handshake.peer.identity', detail: 'Clinic → Lab A · identity confirmed', duration: '6 ms' },
      {
        id: 's5',
        name: 'handshake.policy.evaluate',
        detail: 'Clinic · requester side',
        duration: '8 ms',
        /* The attributes the boundary engine writes (`packages/boundary/src/engine.ts`),
           keys and all. Three of them are longer than the key column is wide, which is
           the case the live screen has for most of the trail (SUP-1336). */
        attributes: [
          { label: 'cohort.cedar.action', value: 'Exchange' },
          { label: 'cohort.cedar.decision', value: 'allow' },
          { label: 'cohort.cedar.diagnostics', value: 'permit-lab-cohort-request' },
          { label: 'cohort.cedar.engine_version', value: '4.16.0' },
          { label: 'cohort.cedar.lang_version', value: '4.7' },
          { label: 'cohort.cedar.mapping_version', value: '1' },
          /* The organization that ran the evaluation, the side it ran and which
             probe it was — a value a person wrote, under a key ending in `id`. It
             has no `kind`, because it is not a digest and the screen no longer
             guesses from the key that it is (SUP-1349). */
          { label: 'cohort.evaluation.id', value: 'clinic:responder:0' },
          {
            label: 'cohort.policy.hash',
            value: 'sha256/7d41b9e05c2a83f6194d7b0c5e8a2f63d1409b7e5c2a8f61034d7b9e0c5a2f68',
            kind: 'identifier',
          },
          { label: 'cohort.side', value: 'requester' },
          { label: 'cohort.round', value: '1' },
        ],
      },
      {
        id: 's6',
        name: 'handshake.outcome',
        detail: 'Clinic → Lab A · ADMITTED',
        duration: '4 ms',
        /* This peer's own states, from the board's handshake for it. An
           ADMITTED outcome is the only one that draws four passes. */
        checks: ['pass', 'pass', 'pass', 'pass'],
        /* The attributes `handshake.outcome` actually carries
           (apps/node/src/handshake/outbound-handshake.service.ts), under the
           `cohort.` prefix OTLP gives every one of them (`prefixedAttributes`,
           ADR-006 decision 4) — which is the key a reader of the bundle finds, and
           so the key this fixture has to carry. There is no "decided by"
           attribute, and a screen that showed one would be inventing a field. */
        attributes: [
          { label: 'cohort.outcome', value: 'ADMITTED', kind: 'outcome' },
          { label: 'cohort.stage', value: 'boundary' },
          { label: 'cohort.reason', value: 'both boundaries permit' },
          { label: 'cohort.side', value: 'requester' },
          { label: 'cohort.peer.hostname', value: 'lab-a.conf-apps.superprotocol.dev' },
          {
            label: 'cohort.exchange.hash',
            value: 'c0a81f47b29d6e35a7140b8c2d9e6f3148a05b7c2e9d4f61038a5b2c7d9e0f41',
            kind: 'identifier',
          },
        ],
      },
      { id: 's7', name: 'handshake.outcome', detail: 'Clinic → Lab B · DECLINED', duration: '6 ms' },
      { id: 's8', name: 'handshake.outcome', detail: 'Clinic → Lab C · BLOCKED', duration: '3 ms' },
    ],
  },
  {
    title: 'The agent, inside the perimeter',
    spans: [
      { id: 's9', name: 'agent.plan', detail: 'Clinic · plan hash only', duration: '2 s' },
      { id: 's10', name: 'agent.tool.call', detail: 'Clinic · 3 calls · argument and result hashes', duration: '12 s' },
      { id: 's11', name: 'agent.model.call', detail: 'Clinic · 86 calls · notes read: 2140', duration: '1 m 42 s' },
      { id: 's12', name: 'agent.conclusion', detail: 'Clinic · conclusion hash · needs-lab', duration: '1 ms' },
    ],
  },
  {
    title: 'The sealed exchange',
    spans: [{ id: 's13', name: 'psi.run', detail: 'Clinic · client side · cardinality only', duration: '2 s' }],
  },
  {
    title: 'What crossed',
    spans: [
      { id: 's14', name: 'egress.message', detail: 'CohortCriteria · Pharma → Clinic', duration: '—' },
      { id: 's15', name: 'egress.message', detail: 'LabRequest · Clinic → Lab A', duration: '—' },
      { id: 's16', name: 'egress.message', detail: 'PsiRound · Clinic ↔ Lab A · 2 messages', duration: '—' },
      { id: 's17', name: 'egress.message', detail: 'CohortResult · Clinic → Pharma', duration: '—' },
    ],
  },
];
