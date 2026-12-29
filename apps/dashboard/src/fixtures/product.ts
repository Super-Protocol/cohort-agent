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

import type { BoundarySlot, ReceiptGroup, SessionEvent, SessionSummary, VerifyCheck } from '@/lib/room';
import type { BoardState, PeerHandshake } from '@/lib/session';
import {
  admittedPeer,
  blockedPeer,
  boardExchange,
  boardLabs,
  boardQuestion,
  boardResult,
  declinedPeer,
  longTextClinic,
  passport,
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

const withRequester = (board: BoardState): BoardState => ({
  ...board,
  peers: [requesterPeer, ...board.peers.filter((peer) => peer.peer.role === 'lab')],
});

/** The clinic's own screen, act by act. */
export const roomQuestion: BoardState = withRequester({
  ...boardQuestion,
  /* The passport arrives with the first typed message, so it exists from the
     act the agent starts working in — not only once a laboratory is involved. */
  passport,
  peers: [admittedPeer, declinedPeer, blockedPeer].map((peer) => ({
    peer: peer.peer,
    steps: [],
  })),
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

const EVENTS: Omit<SessionEvent, 'state'>[] = [
  { id: 'e1', at: '20:39:04', text: 'Pharma and the clinic verified each other', receipt: 'handshake.outcome' },
  { id: 'e2', at: '20:39:12', text: 'Pharma asked for a cohort count', receipt: 'egress.message · CohortCriteria' },
  { id: 'e3', at: '20:41:03', text: 'The clinic’s agent read its own notes', receipt: 'agent.model.call × 86' },
  { id: 'e4', at: '20:41:50', text: 'Three laboratories answered', receipt: 'handshake.outcome × 3' },
  { id: 'e5', at: '20:43:18', text: 'The clinic and Lab A counted the overlap', receipt: 'psi.round × 2' },
  {
    id: 'e6',
    at: '20:43:40',
    text: 'Pharma received a range, and nothing else',
    receipt: 'egress.message · CohortResult',
  },
];

/** The rail with `now` on the nth entry (0-based). */
export function sessionEvents(now: number): SessionEvent[] {
  return EVENTS.map((event, index) => ({
    ...event,
    state: index < now ? 'done' : index === now ? 'now' : 'next',
  }));
}

/** A session that has only just opened: one entry done, five ahead. */
export const eventsEarly = sessionEvents(1);

/* ------------------------------------------------------------------- console */

export const boundarySlots: BoundarySlot[] = [
  { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'classes', value: 'diagnosis, biomarker, demographics', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'raw', value: 'Raw records', effect: 'forbid', source: 'clinic-no-raw-records' },
  { id: 'free-text', value: 'free text', effect: 'forbid', source: 'clinic-no-free-text' },
];

export const cedarSource = `@id("clinic-aggregates")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "aggregate" ||
  context.outputKind == "range"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses
    .containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
forbid (principal, action, resource)
  when { context.rawRecords };

@id("clinic-no-free-text")
forbid (principal, action, resource)
  when { context.freeText };`;

export const sessions: SessionSummary[] = [
  {
    id: '3f1c7a9b4e2d6058',
    participants: ['Pharma', 'Clinic', 'Lab A', 'Lab B', 'Lab C'],
    outcome: 'ADMITTED',
    verdict: 'VERIFIED',
    startedAt: '28 Dec 2026, 20:39 UTC',
    duration: '4 m 38 s',
  },
  {
    id: '9d04b1c62e7a3f85',
    participants: ['Pharma', 'Clinic', 'Lab B'],
    outcome: 'DECLINED',
    verdict: 'VERIFIED',
    startedAt: '27 Dec 2026, 11:02 UTC',
    duration: '1 m 12 s',
  },
  {
    id: 'c7e2a05b93d16f4a',
    participants: ['Pharma', 'Clinic', 'Lab C'],
    outcome: 'BLOCKED',
    verdict: 'INCOMPLETE',
    startedAt: '27 Dec 2026, 09:48 UTC',
    duration: '0 m 41 s',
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

export const receiptGroups: ReceiptGroup[] = [
  {
    title: 'The four checks',
    spans: [
      { id: 's1', name: 'handshake.peer.evidence', detail: 'Clinic → Pharma', duration: '312 ms' },
      { id: 's2', name: 'handshake.policy.evaluate', detail: 'Clinic', duration: '8 ms' },
      {
        id: 's3',
        name: 'handshake.outcome',
        detail: 'Clinic → Lab A · ADMITTED',
        duration: '4 ms',
        attributes: [
          { label: 'Peer', value: 'Lab A' },
          { label: 'Outcome', value: 'ADMITTED', kind: 'outcome' },
          { label: 'Decided by', value: 'Both engines, same request' },
          {
            label: 'Approved version',
            value: 'sha256:7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
            kind: 'identifier',
          },
          { label: 'Boundary', value: 'c41d9a77e2b35f08a6d1c4b2e9f70a35', kind: 'identifier' },
          { label: 'Span', value: '4c1a7e93', kind: 'identifier' },
          { label: 'At', value: '20:41:50.184 UTC' },
        ],
      },
      { id: 's4', name: 'handshake.outcome', detail: 'Clinic → Lab B · DECLINED', duration: '6 ms' },
      { id: 's5', name: 'handshake.outcome', detail: 'Clinic → Lab C · BLOCKED', duration: '3 ms' },
    ],
  },
  {
    title: 'The agent, inside the perimeter',
    spans: [
      { id: 's6', name: 'agent.model.call', detail: 'Clinic · 86 calls · hashes only', duration: '1 m 42 s' },
      { id: 's7', name: 'agent.records.read', detail: 'Clinic · 2140 notes · over MCP', duration: '12 s' },
    ],
  },
  {
    title: 'The sealed exchange',
    spans: [
      { id: 's8', name: 'psi.round', detail: 'Clinic ↔ Lab A · round 1', duration: '420 ms' },
      { id: 's9', name: 'psi.round', detail: 'Clinic ↔ Lab A · round 2', duration: '390 ms' },
      { id: 's10', name: 'psi.result', detail: 'Clinic · cardinality only', duration: '2 ms' },
    ],
  },
  {
    title: 'What crossed',
    spans: [
      { id: 's11', name: 'egress.message', detail: 'CohortCriteria · Pharma → Clinic', duration: '—' },
      { id: 's12', name: 'egress.message', detail: 'LabRequest · Clinic → Lab A', duration: '—' },
      { id: 's13', name: 'egress.message', detail: 'CohortResult · Clinic → Pharma', duration: '—' },
    ],
  },
];
