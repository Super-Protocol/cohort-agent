import type { ConsolePeer, SessionReceipt, SessionSummary as SessionSummaryView } from '@cohort-agent/schemas';

import { product } from '@/copy/product';
import { formatElapsed, isDigest } from '@/lib/identifiers';
import {
  type BoundarySlot,
  checkStatesOf,
  type ReceiptGroup,
  type ReceiptSpan,
  type SessionSummary,
  type VerifyCheck,
} from '@/lib/room';
import type { BoardState, Outcome, PeerHandshake } from '@/lib/session';
import type { ReportRefusal, VerifyReportRead } from '@/lib/verify-report';
import type { BundleSpan } from '@/server/bundle';

/**
 * Everything the product surface renders out of the documents in
 * `packages/schemas/src/console.ts` and the bundle the node publishes.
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
 *   end of a session (`sessionEventsOf`); `receiptGroupsOf` is the whole list,
 *   one row per receipt, because the third column renders *one* receipt's
 *   attributes verbatim and a folded row has no single set of them. A run of
 *   retried refusals is therefore **marked**, never collapsed: `retriedRefusalsOf`
 *   says which refusal was asked again and what the asking ended in, and every
 *   receipt keeps its row (SUP-1363).
 */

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
  if (APPLIED_PREFIXES.some((prefix) => name.startsWith(prefix))) return 'applied';
  return 'other';
}

/**
 * The receipts a *person* is behind (SUP-1389, ADR-010 §3.8).
 *
 * Prefixes rather than the ten span names, for the same reason `agent.` is a
 * prefix: a record this release does not know about joins the group it belongs to
 * without a frontend change. `policy.loaded` is deliberately **not** here — it is
 * a node saying which set it started with, not a person applying one — and stays
 * where it has always been.
 */
const APPLIED_PREFIXES = ['boundary.', 'peers.', 'settings.', 'session.', 'key.', 'console.', 'state.', 'set.'];

const GROUP_ORDER = ['handshake', 'agent', 'sealed', 'crossed', 'applied', 'other'] as const;

/**
 * Every receipt of the session, grouped by the act it belongs to.
 *
 * The **stream** is the list and its order (`GET /internal/session/receipts`);
 * the **bundle** is where a receipt's attributes and its duration come from, by
 * span id. That split is the contract's: the attributes on this screen have to
 * be the signed bytes a reader can re-hash, and a second copy of them shaped for
 * a screen would be a document nobody can check.
 *
 * A receipt the bundle has not got yet — a session still being written — renders
 * with an em dash for its duration and no attributes, which is the honest state
 * of a receipt whose signed form is not published.
 *
 * The four-check strip on a `handshake.outcome` row is filled from *that peer's*
 * own steps on the board and is absent when the board has no peer for it: a
 * strip of four passes drawn under a BLOCKED outcome would be the one thing this
 * screen exists to prevent.
 */
export function receiptGroupsOf(
  receipts: readonly SessionReceipt[],
  { self, peers, spans }: { self: string; peers: readonly PeerHandshake[]; spans: readonly BundleSpan[] },
): ReceiptGroup[] {
  const signed = new Map(spans.map((span) => [span.spanId, span]));
  const retried = retriedRefusalsOf(receipts);
  const byGroup = new Map<string, ReceiptSpan[]>();
  for (const receipt of receipts) {
    const group = actGroupOf(receipt.name);
    const rows = byGroup.get(group) ?? [];
    rows.push(receiptSpanOf(receipt, signed.get(receipt.spanId), self, peers, retried.get(receipt.spanId)));
    byGroup.set(group, rows);
  }
  return GROUP_ORDER.filter((group) => byGroup.has(group)).map((group) => ({
    title: product.receipts.groups[group] ?? group,
    spans: byGroup.get(group) ?? [],
  }));
}

/**
 * Which refusals were asked again, and what the asking ended in (SUP-1363).
 *
 * A session where a peer's evidence read fails and SUP-1285's retry asks again
 * writes one `handshake.outcome` per attempt, so the list carries five, twelve,
 * twenty-one identical `BLOCKED` rows above a peer the same screen reports
 * ADMITTED. Every one of those receipts is true and none of them may be dropped
 * — a rail that hid a refusal could hide any refusal — but a reader cannot tell
 * the refusal that stood from the ones that were superseded.
 *
 * So the fact is recovered from the stream itself and nothing else: inside a
 * **run of consecutive `handshake.outcome` receipts naming the same peer**,
 * every refusal before the run's **final attempt** was asked again, and the
 * run's last receipt is what it ended in. The run is what bounds the claim: the
 * stream is ordered by receipt time and a later outcome for another peer closes
 * the run, so this can never report the end of one conversation as the end of
 * another.
 *
 * The final *attempt* and not the final *receipt*, because one attempt writes
 * **two** of them: the peer verifier's own refusal, with the bare stage, and the
 * node's outcome, with the prefixed one. Reading the last receipt as the last
 * word marked the other half of a run-ending refusal as "asked again" about
 * itself — on the recording that put `asked again · ended BLOCKED` on one of
 * Laboratory C's two `version not approved` rows, which is a fact invented (CTO,
 * 2026-12-30). So the final attempt is the suffix of the run that says what the
 * last receipt says — same outcome, same stage once normalised — and nothing in
 * it is marked, in whichever order the pair landed: the two are written in the
 * same microsecond and the stream breaks the tie by span id, so neither spelling
 * is reliably first.
 *
 * Every failure of this rule withholds a fact rather than inventing one. Two
 * peers' handshakes interleaving makes runs shorter and marks fewer refusals; a
 * run whose attempts all stopped at the same stage and ended there too is one
 * long final attempt and marks none of them.
 *
 * A receipt naming no peer takes part in no run. The pack has no display name
 * for that hostname (`SessionReceipt.peer`), so "the same peer" is a question
 * this screen cannot answer about it.
 */
function retriedRefusalsOf(receipts: readonly SessionReceipt[]): Map<string, Outcome> {
  const outcomes = receipts.filter(
    (receipt): receipt is DecidedReceipt =>
      receipt.name === 'handshake.outcome' && receipt.peer !== undefined && receipt.outcome !== undefined,
  );
  const retried = new Map<string, Outcome>();
  for (let start = 0; start < outcomes.length; ) {
    let end = start;
    while (end + 1 < outcomes.length && outcomes[end + 1].peer === outcomes[start].peer) end += 1;
    const last = outcomes[end];
    /* Back to the first receipt of the final attempt: everything that says what
       the last receipt says is that same attempt, written by both halves of the
       handshake. */
    let attempt = end;
    while (attempt > start && saysTheSame(outcomes[attempt - 1], last)) attempt -= 1;
    for (let index = start; index < attempt; index += 1) {
      if (REFUSALS.has(outcomes[index].outcome)) retried.set(outcomes[index].spanId, last.outcome);
    }
    start = end + 1;
  }
  return retried;
}

/** A `handshake.outcome` receipt that names a peer and carries a decision. */
type DecidedReceipt = SessionReceipt & { peer: string; outcome: Outcome };

/**
 * Whether two outcome receipts of one peer record the same thing.
 *
 * The stage decides it together with the outcome, and in its bare spelling: the
 * two receipts of one attempt differ in exactly that prefix. A receipt carrying
 * no stage at all — an older node — compares equal to another that carries none,
 * which folds the two into one attempt and marks neither: the conservative
 * answer, and the only one available without the fact.
 */
function saysTheSame(receipt: DecidedReceipt, other: DecidedReceipt): boolean {
  return receipt.outcome === other.outcome && bareStageOf(receipt.stage) === bareStageOf(other.stage);
}

/**
 * A stage in the one spelling both halves of a handshake agree on.
 *
 * `attestation.digest` off the node's outcome and `digest` off the peer
 * verifier's refusal are the same stage, the way `stepOfStage` reads them as the
 * same check on the Session Room.
 */
function bareStageOf(stage?: string): string {
  if (stage === undefined) return '';
  return stage.startsWith('attestation.') ? stage.slice('attestation.'.length) : stage;
}

/**
 * The outcomes that are a refusal, which is what can be retried.
 *
 * `ERROR` is not among them: it is never rendered as a decision (ADR-001 item 5),
 * and a row that reported it as a refusal that was later admitted would be this
 * screen deciding that a handshake which could not finish had an outcome. A run
 * that *ends* in one says only that its refusals were asked again — see
 * `retriedNoteOf`.
 */
const REFUSALS = new Set<string>(['BLOCKED', 'DECLINED']);

/**
 * What the mark on a retried refusal says.
 *
 * The ending is named where it is a decision, and withheld where it is not: a
 * run that ends in `ERROR` ends in a handshake that could not finish, and
 * `ended ERROR` would be this screen rendering as a decision the one outcome
 * that never is (ADR-001 item 5). That the refusal was asked again is still a
 * fact the stream carries, and it is still the fact the row is unreadable
 * without.
 */
function retriedNoteOf(ended: Outcome): string {
  if (ended === 'ERROR') return product.receipts.retriedOnly;
  return fill(product.receipts.retried, { outcome: ended });
}

/** One optional field, present only where there is a value for it. */
function pick<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

function receiptSpanOf(
  receipt: SessionReceipt,
  signed: BundleSpan | undefined,
  self: string,
  peers: readonly PeerHandshake[],
  /** The outcome the run of asks ended in, where this refusal was asked again. */
  retriedEndedAs: Outcome | undefined,
): ReceiptSpan {
  const peer = receipt.peer === undefined ? undefined : peers.find((candidate) => candidate.peer.name === receipt.peer);
  return {
    id: receipt.spanId,
    name: receipt.name,
    detail: detailOf(receipt, self),
    ...pick('refusal', refusalStageOf(receipt)),
    duration: formatDuration(signed === undefined ? undefined : signed.endedAtMs - signed.startedAtMs),
    ...(signed === undefined ? {} : { attributes: signed.attributes.map(attributeOf) }),
    ...(receipt.name === 'handshake.outcome' && peer !== undefined
      ? { checks: checkStatesOf(peer.steps, peer.outcome) }
      : {}),
    ...pick('retried', retriedEndedAs === undefined ? undefined : retriedNoteOf(retriedEndedAs)),
  };
}

/**
 * The line beside a receipt's name: who it is about and what it decided.
 *
 * Built from the receipt's own typed attributes — the schema it carries, the
 * direction it went, the peer it names, the outcome it recorded — and the display
 * name of the node that wrote it. No part of it is a sentence: every piece is a
 * value out of the receipt, and a receipt that names nobody says only `self`.
 *
 * Where a refusal stopped is **not** here, and that is the point of its own field:
 * this is the slot that truncates, and a stage appended to it cost the row its
 * `BLOCKED` at 1440 (SUP-1363).
 */
function detailOf(receipt: SessionReceipt, self: string): string {
  const parts: string[] = [];
  if (receipt.schema !== undefined) parts.push(receipt.schema);
  if (receipt.peer === undefined) parts.push(self);
  else if (receipt.direction === 'in') parts.push(`${receipt.peer} → ${self}`);
  else parts.push(`${self} → ${receipt.peer}`);
  if (receipt.outcome !== undefined) parts.push(receipt.outcome);
  return parts.join(' · ');
}

/**
 * Where a refusal stopped, in words, or nothing (SUP-1363).
 *
 * Nothing on an ADMITTED outcome: an admitted handshake stopped nowhere, and
 * `boundary.admitted` beside the word ADMITTED is the one fact the row already
 * carries. Nothing either on a receipt with no stage — an older node, or a span
 * that is not an outcome — because the stage is the node's and this file does not
 * supply a missing one.
 *
 * Both spellings resolve to the same phrase (`bareStageOf`): the verifier writes
 * `digest` on its own refusal and the node writes `attestation.digest` on the
 * outcome, and a screen that read one of them as unrecognised would report a
 * digest refusal twice, once in words and once as a raw stage name.
 */
function refusalStageOf(receipt: SessionReceipt): string | undefined {
  if (receipt.stage === undefined || receipt.outcome === undefined || receipt.outcome === 'ADMITTED') return undefined;
  const bare = bareStageOf(receipt.stage);
  /* `hasOwn` rather than a plain lookup, for the same reason `verifyChecksOf`
     uses it: the stage comes off a document the node served, and `constructor`
     or `toString` would otherwise read a member of `Object.prototype` as this
     release's words for where a handshake stopped. */
  if (!Object.hasOwn(product.receipts.stages, bare)) return receipt.stage;
  return product.receipts.stages[bare] ?? receipt.stage;
}

/**
 * How one attribute is rendered.
 *
 * The node serves the label and the value and nothing about either's rendering,
 * which is what keeps a wording change out of the measured image. The label is
 * the receipt's own key, `cohort.` prefix and all: it is what a reader re-hashing
 * the bundle will find, and a screen that tidied it would be showing a key the
 * signed bytes do not carry.
 *
 * Which is also why the **value** decides whether it is drawn as a digest, and
 * never the key. A label rule — any key ending in `hash`, `digest`, `jti` or `id`
 * — reads the key's last two letters and gets the value wrong whenever they
 * disagree: `cohort.evaluation.id` carries `clinic:responder:0`,
 * `cohort.session_id` carries the session's name, `cohort.agent.dataset_id`
 * carries `clinic-records`, and each of them was cut to twelve characters and
 * grouped in fours as though it were a hash (SUP-1349). `isDigest()` asks the one
 * question that matters, and an attribute it says no to is shown whole — which is
 * what this column promises: the signed bytes, re-checkable against the bundle.
 *
 * Nothing is lost at the other end either. A digest arriving under a key no rule
 * anticipated is still recognised, because it is still a digest.
 */
function attributeOf(attribute: { label: string; value: string }): NonNullable<ReceiptSpan['attributes']>[number] {
  if (attribute.label.endsWith('outcome') && attribute.value !== 'ERROR' && OUTCOMES.has(attribute.value)) {
    return { ...attribute, kind: 'outcome' };
  }
  if (isDigest(attribute.value)) return { ...attribute, kind: 'identifier' };
  return { ...attribute, kind: 'text' };
}

const OUTCOMES = new Set<string>(['ADMITTED', 'DECLINED', 'BLOCKED']);

/**
 * A duration a person reads, from the span's own start and end.
 *
 * An em dash for a receipt whose signed form is not in the bundle: a step written
 * as one point in time did not take no time, and `0 ms` would say it did. A span
 * that took less than a millisecond says so rather than rounding to zero.
 */
export function formatDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return '—';
  if (durationMs < 1) return '< 1 ms';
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
export function verifyChecksOf(checks: readonly { id: string; state: VerifyCheck['state'] }[]): VerifyCheck[] {
  return checks.map((check) => ({
    id: check.id,
    /* `hasOwn` rather than a plain lookup: a step id comes out of a report a
       reader chose, and `constructor` or `toString` would otherwise read a
       member of `Object.prototype` as this release's wording of that step. */
    text: Object.hasOwn(product.receipts.checks, check.id) ? (product.receipts.checks[check.id] ?? check.id) : check.id,
    state: check.state,
  }));
}

/**
 * What the verdict area says when no `verify` report has reached the screen.
 *
 * The screen used to say "No verify run yet" here, on a live node, while the
 * receipt list beside it filled up in front of the reader — and in a film whose
 * whole claim is "verify it yourself" that reads as a product that cannot
 * (SUP-1355). The state is not an absence: a session is running or it has ended,
 * it has written a number of receipts that is on the screen already, and verify
 * runs elsewhere afterwards. So the banner says *that*, in the present tense,
 * out of the two node facts it takes.
 *
 * Which of the two sentences is said is the node's `endedAt` for this session and
 * nothing inferred: it is the instant the `egress.message` receipt carrying the
 * result left, so a node that has sent its answer says the session ended and one
 * that has not says it is running. A node that *received* the answer is served no
 * `endedAt` at all (`sessionSummarySchema`) and goes on saying it is running,
 * which is true of it — its session is open and it closed nothing.
 */
export function verifyClaimOf(
  receipts: number,
  sessions: readonly SessionSummaryView[],
  sessionId: string,
  startedAt = '',
): { headline: string; note: string; headerNote: string } {
  const ended = sessions.some((session) => session.id === sessionId && session.endedAt !== undefined);
  const claim = product.receipts.claim;
  const written = plural(receipts, 'receipt');
  return {
    headline: fill(ended ? claim.ended : claim.running, { receipts: written }),
    note: ended ? claim.endedNote : claim.runningNote,
    /* The header's own line, the shape it has under a verdict: the sentence
       belongs to the banner and saying it twice leaves the reader with one fact
       and none of the bundle's (Design Engineer, 2026-12-30). */
    headerNote: fill(claim.headerNote, { receipts: written, opened: startedAt.slice(11, 16) }),
  };
}

/**
 * A count and its noun, agreeing.
 *
 * The one grammatical rule this surface needs, and it needs it because every
 * count on it is live: a session's first seconds are one receipt, and a node's
 * own published bundle is one node. Both read "1 receipts" / "1 nodes" out of a
 * template with the plural baked in (Design Engineer, 2026-12-30).
 */
export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

/**
 * How large a file an officer chose, as a person reads a file size.
 *
 * Two controls take a file — a pinned-root document on the peers screen and a
 * state archive on the organization's — and one of them meets a body ceiling:
 * an archive grows by roughly 150 kB per applied generation, and a deployment
 * that caps the body below it refuses the larger one every time (SUP-1446). So
 * the size is on screen before the send, and there is one formatter rather than
 * a second one that rounds differently from the first.
 *
 * kB up to a megabyte and one decimal of MB past it: the decimal is what makes
 * the number actionable at exactly the scale where it matters — `1.1 MB` beside
 * an ingress that accepts one is the whole answer, where `1099 kB` is arithmetic
 * somebody has to do. Never `0 kB`, because a file that exists is not nothing.
 */
export function formatBytes(bytes: number): string {
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} kB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/**
 * Why a report a reader loaded is not a verdict over the session on screen.
 *
 * One line, naming both sides of whatever did not match, because the refusal is
 * what makes the action safe to offer at all: a screen that quietly ignored a
 * report for another session would be a screen that might also quietly accept
 * one. The codes are `matchReport`'s and the words are this file's, the same
 * split every other sentence on this surface is built on.
 */
export function refusalOf(refused: ReportRefusal): string {
  const load = product.receipts.load;
  const sides = { theirs: refused.theirs ?? '', ours: refused.ours ?? '' };
  if (refused.reason === 'other-session') return fill(load.otherSession, sides);
  if (refused.reason === 'other-anchor') return fill(load.otherAnchor, sides);
  if (refused.reason === 'other-run') return fill(load.otherRun, sides);
  if (refused.reason === 'no-bundle') return load.noBundle;
  return load.notAReport;
}

/* ------------------------------------------------------------------- sessions */

/**
 * The sessions list, with the times rendered.
 *
 * The node serves instants and this renders them, because a duration a person
 * reads is a rendering and not a fact — and because a duration the *node*
 * computed would keep growing after the session had produced its answer. A
 * session still open has an end it has not reached, so it shows its start and no
 * duration rather than a length counted to now.
 *
 * The verdict column is the `verify` report's, not the node's: a node that
 * reported its own session VERIFIED would be asserting the one thing the proof
 * surface exists not to take on trust. A session no report covers has no verdict.
 */
export function sessionSummariesOf(
  sessions: readonly SessionSummaryView[],
  verify?: Pick<VerifyReportRead, 'sessionId' | 'verdict'>,
): SessionSummary[] {
  return sessions.map((session) => ({
    id: session.id,
    participants: [...session.participants],
    end: session.end,
    outcomes: session.outcomes,
    ...(verify !== undefined && verify.sessionId === session.id ? { verdict: verify.verdict } : {}),
    startedAt: formatMoment(session.startedAt),
    duration: session.endedAt === undefined ? '—' : formatSpan(session.startedAt, session.endedAt),
  }));
}

/**
 * `2026-12-28T20:39:04Z` → `28 Dec 2026, 20:39 UTC`. The node's clock, always.
 *
 * Exported because the operator console renders the same moment in the same
 * words: the change history's `when` column and the line under the applied
 * sentence are both a node timestamp, and two spellings of one instant on two
 * screens of one console is the kind of difference a reader reads as two facts.
 */
export function formatMoment(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const month = MONTHS[date.getUTCMonth()] ?? '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatSpan(from: string, to: string): string {
  const seconds = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1_000);
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  return `${Math.floor(seconds / 60)} m ${seconds % 60} s`;
}

/* ------------------------------------------------------------------- console */

/**
 * The boundary sentence, slot for slot as the signed set gave it.
 *
 * One substitution, and it is the contract's: the two `forbid` slots carry the
 * Cedar context attribute the rule is keyed on (`rawRecords`, `freeText`),
 * because a noun in that document would be English inside the measured node
 * image. The noun for those two ids is read here, out of the same copy file as
 * every other word on that screen.
 */
export function boundarySlotsOf(slots: readonly BoundarySlot[]): BoundarySlot[] {
  return slots.map((slot) => ({
    id: slot.id,
    value: product.console.slotNouns[slot.id] ?? slot.value,
    effect: slot.effect,
    source: slot.source,
  }));
}

/** One row of "who may ask, and under which version". */
export interface PeerRow {
  name: string;
  /** What this peer last asked for, as this node admitted it. */
  request?: string;
  /** The version this node observed it running, or the one its officer approved. */
  digest?: string;
  /** True when the observed version is not among the approved ones. */
  mismatch?: boolean;
  outcome?: Exclude<Outcome, 'ERROR'>;
}

/**
 * The peers table, from the officer-signed pack.
 *
 * One row per peer the pack approves — not per peer this node has spoken to —
 * because the question the page answers is who *may* ask. What the session added
 * is this node's own observation and is absent until it has one: a peer with no
 * handshake yet shows its approved version and no decision.
 */
export function peerRowsOf(peers: readonly ConsolePeer[]): PeerRow[] {
  return peers.map((peer) => {
    const approved = peer.approvedDigests;
    const observed = peer.observedDigest;
    return {
      name: peer.displayName,
      ...(peer.lastRequest === undefined ? {} : { request: requestOf(peer.lastRequest) }),
      ...((observed ?? approved[0]) ? { digest: observed ?? approved[0] } : {}),
      ...(observed !== undefined && !approved.includes(observed) ? { mismatch: true } : {}),
      ...(peer.outcome === undefined || peer.outcome === 'ERROR' ? {} : { outcome: peer.outcome }),
    };
  });
}

/**
 * The rows the board can draw when the console document is not served.
 *
 * It is whatever the Session Room is drawing beside it, so the table says
 * nothing the screen next to it does not: the peers this node has a handshake
 * with, and — since SUP-1352 — the laboratories its own pack names and has not
 * contacted, which arrive as a name and nothing else. A row with no version and
 * no decision is the honest form of a peer nothing has been observed about; the
 * approved version beside it is the console document's to serve, and this is the
 * fallback for when that document is not there.
 */
export function peerRowsOfBoard(peers: readonly PeerHandshake[]): PeerRow[] {
  return peers.map((peer) => ({
    name: peer.peer.name,
    ...((peer.digestMismatch?.observed ?? peer.peer.evidenceDigest)
      ? { digest: peer.digestMismatch?.observed ?? peer.peer.evidenceDigest }
      : {}),
    ...(peer.digestMismatch === undefined ? {} : { mismatch: true }),
    ...(peer.outcome === undefined ? {} : { outcome: peer.outcome }),
  }));
}

/**
 * What a peer asked for, as this node admitted it.
 *
 * The proposal's own values — the output kind, the attribute classes and the
 * floor — in the vocabulary of the boundary sentence above it, because they are
 * the same vocabulary: the sentence is what decided this request.
 */
function requestOf(request: {
  outputKind: string;
  minSampleSize: number;
  attributeClasses: readonly string[];
}): string {
  return fill(product.console.lastRequest, {
    kind: request.outputKind,
    classes: request.attributeClasses.join(', '),
    minimum: request.minSampleSize,
  });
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
