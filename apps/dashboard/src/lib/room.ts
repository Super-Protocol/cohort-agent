/**
 * The view contract of the product surface designed in SUP-1309.
 *
 * `src/lib/session.ts` stays the contract for node state and is reused as-is:
 * `NodeSummary`, `PeerHandshake`, `PerimeterState`, `PsiState`,
 * `CohortResultState` and `VerifyLine` are unchanged, and every field the new
 * screens render is one of those. This file adds only what the audit board never
 * needed, and each addition names the receipts it is a projection of, so
 * SUP-1313 knows exactly what to serve and what not to invent.
 */
import type { Outcome } from '@/lib/session';

/**
 * Which act the Session Room is in. Derived from session state, never set by
 * hand — the same rule as `BoardState.act`, with `opening` and `answer` split
 * out because the narration (SUP-1311) names them separately.
 */
export type ActId = 'opening' | 'question' | 'laboratories' | 'exchange' | 'answer' | 'proof';

/**
 * One line of the session timeline.
 *
 * **New on the contract (SUP-1313).** It is a projection of receipts the node
 * already writes — one event per receipt or per group of identical receipts —
 * and not a new fact: `at` is the receipt's timestamp, `receipt` is its span
 * name, and `text` is a plain-language summary the node derives and labels as
 * derived. The frontend never composes this text itself.
 */
export interface SessionEvent {
  id: string;
  /** Wall-clock of the receipt, rendered as UTC. */
  at: string;
  /** One sentence, from the node. Twelve words or fewer by design. */
  text: string;
  /** The span name, e.g. `handshake.outcome`, or `handshake.outcome × 3`. */
  receipt?: string;
  state: 'done' | 'now' | 'next';
}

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

/**
 * A row of the sessions list — the page a person actually lands on (CEO,
 * 2026-12-29). Every field is already in the session bundle manifest.
 */
export interface SessionSummary {
  id: string;
  /** Display names of the organizations that took part, in pack order. */
  participants: string[];
  /** The session's own outcome: the decision that ended it. */
  outcome: Exclude<Outcome, 'ERROR'>;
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
