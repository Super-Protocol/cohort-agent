import type {
  BoundarySlotView,
  SessionReceiptView,
  SessionSummaryView,
  VerifyCheckView,
  VerifyLineView,
} from '@cohort-agent/schemas';

import { product } from '@/copy/product';
import { formatElapsed } from '@/lib/identifiers';
import {
  type BoundarySlot,
  checkStatesOf,
  type ReceiptGroup,
  type ReceiptSpan,
  type SessionReceipt,
  type SessionSummary,
  type VerifyCheck,
} from '@/lib/room';
import type { BoardState, PeerHandshake, VerifyLine } from '@/lib/session';

/**
 * Everything the product surface renders out of the documents in
 * `packages/schemas/src/product.ts`.
 *
 * The division of labour is the CTO's decision of 2026-12-29: the node serves
 * receipts, and the sentences, the groupings, the formats and the acts are this
 * file's and `src/copy/product.ts`'s. Three consequences run through all of it:
 *
 * - **Nothing here invents a fact.** Every function is a projection of a document
 *   the node served; a value with no source in one is absent, and the screen
 *   renders the absence.
 * - **A name this release does not know is rendered, not guessed.** An unknown
 *   span name keeps its name, an unknown verify step keeps its id. A node that
 *   starts writing something new tells the truth without a frontend release.
 * - **The rail folds, the receipts view does not.** The rail is a window onto the
 *   end of a session (`sessionEventsOf`); this file's `receiptGroupsOf` is the
 *   whole list, one row per receipt, because the third column renders *one*
 *   receipt's attributes verbatim and a folded row has no single set of them.
 */

/* ------------------------------------------------------------------- the rail */

/**
 * The rail's view of the stream: the fields `sessionEventsOf` interpolates, and
 * nothing else.
 *
 * `SessionReceipt` is deliberately narrower than the wire — durations and raw
 * attributes belong to the receipts view — so the rail cannot start rendering a
 * field it was not designed around.
 */
export function railReceiptsOf(receipts: readonly SessionReceiptView[]): SessionReceipt[] {
  return receipts.map(({ spanId, name, at, peer, outcome, schema, direction }) => ({
    spanId,
    name,
    at,
    ...(peer === undefined ? {} : { peer }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(schema === undefined ? {} : { schema }),
    ...(direction === undefined ? {} : { direction }),
  }));
}

/* --------------------------------------------------------- the receipts view */

/**
 * Which act a receipt belongs to, from its span name alone.
 *
 * The node names no act — it serves the receipts in the order it wrote them — so
 * the grouping is here, and it is a prefix rule rather than a list: a new
 * `agent.*` span joins the agent's group without this file changing, and a span
 * matching nothing lands in the last group under its own name rather than being
 * dropped.
 */
export function actGroupOf(name: string): keyof typeof product.receipts.groups {
  if (name.startsWith('handshake.')) return 'handshake';
  if (name.startsWith('agent.')) return 'agent';
  if (name.startsWith('psi.')) return 'sealed';
  if (name === 'egress.message') return 'crossed';
  return 'other';
}

const GROUP_ORDER = ['handshake', 'agent', 'sealed', 'crossed', 'other'] as const;

/**
 * Every receipt of the session, grouped by the act it belongs to.
 *
 * One row per receipt, in the order the node wrote them. The four-check strip on
 * a `handshake.outcome` row is filled from *that peer's* own steps on the board
 * and is absent when the board has no peer for it: a strip of four passes drawn
 * under a BLOCKED outcome would be the one thing this screen exists to prevent.
 */
export function receiptGroupsOf(
  receipts: readonly SessionReceiptView[],
  { self, peers }: { self: string; peers: readonly PeerHandshake[] },
): ReceiptGroup[] {
  const byGroup = new Map<string, ReceiptSpan[]>();
  for (const receipt of receipts) {
    const group = actGroupOf(receipt.name);
    const spans = byGroup.get(group) ?? [];
    spans.push(receiptSpanOf(receipt, self, peers));
    byGroup.set(group, spans);
  }
  return GROUP_ORDER.filter((group) => byGroup.has(group)).map((group) => ({
    title: product.receipts.groups[group] ?? group,
    spans: byGroup.get(group) ?? [],
  }));
}

function receiptSpanOf(receipt: SessionReceiptView, self: string, peers: readonly PeerHandshake[]): ReceiptSpan {
  const peer = receipt.peer === undefined ? undefined : peers.find((candidate) => candidate.peer.name === receipt.peer);
  return {
    id: receipt.spanId,
    name: receipt.name,
    detail: detailOf(receipt, self),
    duration: formatDuration(receipt.durationMs),
    ...(receipt.attributes === undefined ? {} : { attributes: receipt.attributes.map(attributeOf) }),
    ...(receipt.name === 'handshake.outcome' && peer !== undefined
      ? { checks: checkStatesOf(peer.steps, peer.outcome) }
      : {}),
  };
}

/**
 * The line beside a receipt's name: who it is about and what it decided.
 *
 * Built from the receipt's own typed attributes — the schema it carries, the
 * direction it went, the peer it names, the outcome it recorded — and the display
 * name of the node that wrote it. No part of it is a sentence: every piece is a
 * value out of the receipt, and a receipt that names nobody says only `self`.
 */
function detailOf(receipt: SessionReceiptView, self: string): string {
  const parts: string[] = [];
  if (receipt.schema !== undefined) parts.push(receipt.schema);
  if (receipt.peer === undefined) parts.push(self);
  else if (receipt.direction === 'in') parts.push(`${receipt.peer} → ${self}`);
  else parts.push(`${self} → ${receipt.peer}`);
  if (receipt.outcome !== undefined) parts.push(receipt.outcome);
  return parts.join(' · ');
}

/** Labels whose values are machine identifiers, and are shortened as such. */
const IDENTIFIER_LABEL = /(hash|digest|span|jti|fingerprint|_id|\bid)$/i;

/**
 * How one attribute is rendered, decided from its label.
 *
 * The node serves the label and the value and nothing about either's rendering,
 * which is what keeps a wording change out of the measured image. An attribute
 * this rule classifies as plain text is still shown in full.
 */
function attributeOf(attribute: { label: string; value: string }): NonNullable<ReceiptSpan['attributes']>[number] {
  if (attribute.label === 'outcome' && attribute.value !== 'ERROR') {
    return { ...attribute, kind: 'outcome' };
  }
  if (IDENTIFIER_LABEL.test(attribute.label)) return { ...attribute, kind: 'identifier' };
  return { ...attribute, kind: 'text' };
}

/**
 * A duration a person reads, from the span's own start and end.
 *
 * An em dash for a receipt with no duration: a step written as one point in time
 * did not take no time, and `0 ms` would say it did.
 */
export function formatDuration(durationMs?: number): string {
  if (durationMs === undefined) return '—';
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;
  const seconds = Math.round(durationMs / 1_000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} m ${seconds % 60} s`;
}

/* ----------------------------------------------------------- verify and proof */

/**
 * The ten steps, each with this design's wording of it.
 *
 * A step id with no sentence in `product.receipts.checks` is rendered by its id —
 * the same rule as an unknown span name, and for the same reason: a release of
 * the CLI that gains a step must be able to report it before this file has a line.
 */
export function verifyChecksOf(checks: readonly VerifyCheckView[]): VerifyCheck[] {
  return checks.map((check) => ({
    id: check.id,
    text: product.receipts.checks[check.id] ?? check.id,
    state: check.state,
  }));
}

/** The transcript, as the CLI classified it. Nothing here re-tones a line. */
export function verifyLinesOf(transcript: readonly VerifyLineView[]): VerifyLine[] {
  return transcript.map((line) => ({
    kind: line.kind,
    text: line.text,
    ...(line.tone === undefined ? {} : { tone: line.tone }),
  }));
}

/* ------------------------------------------------------------------- sessions */

/**
 * The sessions list, with the times rendered.
 *
 * The node serves ISO 8601 and this renders it, because a duration a person reads
 * is a rendering and not a fact: a session still open has an end time it has not
 * reached, so it shows its start and no duration rather than a duration counted
 * to now.
 */
export function sessionSummariesOf(sessions: readonly SessionSummaryView[]): SessionSummary[] {
  return sessions.map((session) => ({
    id: session.id,
    participants: [...session.participants],
    end: session.end,
    outcomes: session.outcomes,
    ...(session.verdict === undefined ? {} : { verdict: session.verdict }),
    startedAt: formatStart(session.startedAt),
    duration: session.endedAt === undefined ? '—' : formatSpan(session.startedAt, session.endedAt),
  }));
}

/** `2026-12-28T20:39:04Z` → `28 Dec 2026, 20:39 UTC`. The node's clock, always. */
function formatStart(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const month = MONTHS[date.getUTCMonth()] ?? '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatSpan(from: string, to: string): string {
  const seconds = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1_000));
  if (Number.isNaN(seconds)) return '—';
  return `${Math.floor(seconds / 60)} m ${seconds % 60} s`;
}

/* ------------------------------------------------------------------- console */

/** The boundary sentence, slot for slot as the signed set gave it. */
export function boundarySlotsOf(slots: readonly BoundarySlotView[]): BoundarySlot[] {
  return slots.map((slot) => ({ id: slot.id, value: slot.value, effect: slot.effect, source: slot.source }));
}

/**
 * What each peer last asked this node for, keyed by display name.
 *
 * The last `egress.message` that named the peer, by its schema. It is the only
 * answer to that question in any document the node serves — a handshake records
 * the exchange hash and the outcome, never what was in the request — so a peer
 * with no message yet has no entry and the table renders the absence.
 */
export function lastRequestsOf(receipts: readonly SessionReceiptView[]): Record<string, string> {
  const requests: Record<string, string> = {};
  for (const receipt of receipts) {
    if (receipt.name !== 'egress.message') continue;
    if (receipt.peer === undefined || receipt.schema === undefined) continue;
    requests[receipt.peer] = receipt.schema;
  }
  return requests;
}

/* --------------------------------------------------------------- the top bar */

/**
 * What the live Session Room is a session of.
 *
 * The node holds no study title — the sponsor's brief stays inside the sponsor's
 * perimeter — so the subtitle carries only what it served: the session id, how
 * many organizations are in it, and the start time off its own clock.
 */
export function sessionSubtitleOf(board: BoardState, parties: number): string {
  const template = parties === 1 ? product.room.sessionSubtitleOne : product.room.sessionSubtitle;
  return fill(template, {
    session: board.header.sessionId,
    parties,
    time: board.header.startedAt.slice(11, 19),
  });
}

/**
 * How long the session has been running, on the node's clock and never the
 * browser's: `observedAt` is when the node answered, `startedAt` is when its
 * receipt store opened, and every other value on the screen comes from the same
 * two documents.
 */
export function elapsedOf(board: BoardState): string {
  const { startedAt, observedAt } = board.header;
  if (observedAt === undefined) return formatElapsed(0);
  return formatElapsed((new Date(observedAt).getTime() - new Date(startedAt).getTime()) / 1_000);
}

export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));
}
