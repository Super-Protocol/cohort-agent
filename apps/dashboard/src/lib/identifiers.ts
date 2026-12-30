/**
 * How a machine-produced identifier is shortened on screen.
 *
 * Two rules, and they are the whole policy:
 *
 * 1. A shortened identifier is always rendered with its full value reachable —
 *    `title` for the pointer, `aria-label` for the screen reader — so the screen
 *    abbreviates, never withholds. `shortenedLabel()` builds that pair.
 * 2. The prefix length is fixed per kind, never per layout. Twelve hex characters
 *    for a deployment digest, because `digest12` is the same twelve characters the
 *    SPIFFE ID carries (architecture section 6): the header, the node card and the
 *    passport then show literally the same string, which is what lets a viewer
 *    match them by eye.
 *
 * A **path** is not one of those kinds and is not shortened like one. A digest is
 * identified by its head, a directory by its tail: cutting `verify`'s trust anchor
 * to eight leading characters produces `/home/de`, which names nothing a reader can
 * check (SUP-1336). `shortenPath()` keeps the end and drops the beginning instead.
 *
 * And a value that is **not** a digest is never shortened as one. Where the kind is
 * not fixed by the call site — a receipt attribute, served as a key and a string —
 * `isDigest()` answers it from the value, because a key's last two letters do not
 * say what it carries (SUP-1349).
 */

export const PREFIX_LENGTH = {
  /** Deployment Evidence digest — 12 hex chars, grouped 4-4-4. */
  digest: 12,
  /** TLS leaf fingerprint — 8, grouped 4-4. */
  fingerprint: 8,
  /** Cedar policy meaning hash — 8. */
  policyHash: 8,
  /** AuthZEN exchange request hash — 8. */
  exchangeHash: 8,
  /** OpenTelemetry span id — 8. */
  spanId: 8,
  /** Passport jti — 8. */
  jti: 8,
  /** PSI result hash — 8. */
  psiResultHash: 8,
} as const;

export type IdentifierKind = keyof typeof PREFIX_LENGTH;

/** Everything the `Identifier` primitive renders: a shortened digest, or a path. */
export type DisplayKind = IdentifierKind | 'path';

const GROUP_SIZE = 4;
/** Hair space. Groups digits without implying a separator character. */
const GROUP_SEPARATOR = ' ';

/**
 * The algorithm framing a digest arrives in, matched by the algorithm's **name**.
 *
 * Both framings this repository writes are here: `sha256:<hex>`, as a listing and
 * an image digest are written, and `sha256/<base64url>`, which is how every hash
 * in the application travels (`sha256Schema`).
 *
 * It is a list of names and not a shape on purpose. A pattern as loose as
 * `^[a-z0-9-]+[:/]` reads the first segment of any colon-separated value as
 * framing: on `clinic:responder:0` — the `evaluation.id` the boundary engine
 * writes — it dropped the organization that ran the evaluation, and the screen
 * showed a value the signed bytes do not carry (SUP-1349).
 */
const DIGEST_FRAMING = /^(?:sha1|sha224|sha256|sha384|sha512|sha3-256|sha3-512|blake2b|blake3|md5)[:/]/i;

/**
 * A digest once its framing is off: hex, or base64url at sha256's 43 characters.
 *
 * Sixteen hex characters is the shortest full digest the product writes — a span
 * id, a passport `jti`, a delegation chain id — and a digest never has an odd
 * number of them. Forty-three is `sha256/<base64url>`'s body exactly
 * (`sha256Schema`).
 */
const DIGEST_BODY = /^(?:[0-9a-fA-F]{2}){8,}$|^[A-Za-z0-9_-]{43}$/;

/**
 * Whether a value *is* a digest — asked of the value, never of the key it came
 * under.
 *
 * What makes this the question: a receipt attribute's rendering used to be chosen
 * by the tail of its key, so every key ending in `id` was drawn as a hash.
 * `cohort.evaluation.id` carries `clinic:responder:0`, `cohort.session_id` carries
 * a session name and `cohort.agent.dataset_id` carries `clinic-records` — none of
 * them a digest, all of them cut to twelve characters and grouped in fours
 * (SUP-1349). A value the screen cannot recognise as a digest is shown whole,
 * which is the safe direction: a long value wraps, a shortened one misleads.
 */
export function isDigest(value: string): boolean {
  return DIGEST_BODY.test(value.trim().replace(DIGEST_FRAMING, ''));
}

/**
 * Drops the algorithm framing and leaves the value itself alone.
 *
 * The case is normalised only for a hex digest — base64url is case-significant,
 * and lower-casing a policy hash would put a value on screen that is not the
 * value the officer signed. A value carrying no framing this repository writes is
 * returned as it came.
 */
export function normalizeDigest(value: string): string {
  const withoutFraming = value.replace(DIGEST_FRAMING, '');
  return /^[0-9a-f]+$/i.test(withoutFraming) ? withoutFraming.toLowerCase() : withoutFraming;
}

export function shorten(value: string, kind: IdentifierKind): string {
  const normalized = normalizeDigest(value.trim());
  const head = normalized.slice(0, PREFIX_LENGTH[kind]);
  const groups = head.match(new RegExp(`.{1,${GROUP_SIZE}}`, 'g')) ?? [head];
  return groups.join(GROUP_SEPARATOR);
}

/**
 * How long a path is allowed to be on screen, in characters.
 *
 * Wide enough for every anchor a chart mounts (`/etc/cohort-agent/anchor`) and for
 * a working directory a person would recognise; a path longer than this keeps its
 * end, where the directory's own name is.
 */
export const PATH_BUDGET = 32;

/** Marks the segments `shortenPath()` dropped. One character, so it costs one. */
const ELLIPSIS = '…';

/**
 * A filesystem path, shortened from the front.
 *
 * `/home/denis/qa/sup-1312/work/anchor` becomes `…/denis/qa/sup-1312/work/anchor`:
 * whole segments are dropped from the head until the rest fits, because the head of
 * a path says whose machine it was and the tail says which directory. A path that
 * already fits is shown exactly as the report wrote it — no framing is stripped and
 * no separator is added, so what is on screen is what `--trust` was given.
 *
 * A single final segment longer than the budget is cut rather than dropped: a
 * truncated name is still the end of the path, and dropping it would leave an
 * ellipsis standing for the whole value.
 */
export function shortenPath(value: string): string {
  const path = value.trim();
  if (path.length <= PATH_BUDGET) return path;
  const segments = path.split('/').filter((segment) => segment.length > 0);
  const kept: string[] = [];
  for (const segment of [...segments].reverse()) {
    const candidate = [segment, ...kept].join('/');
    if (kept.length > 0 && `${ELLIPSIS}/${candidate}`.length > PATH_BUDGET) break;
    kept.unshift(segment);
  }
  const tail = kept.join('/');
  if (`${ELLIPSIS}/${tail}`.length <= PATH_BUDGET) return `${ELLIPSIS}/${tail}`;
  return `${ELLIPSIS}${tail.slice(tail.length - (PATH_BUDGET - ELLIPSIS.length))}`;
}

/** The props every shortened value is rendered with: what is visible, and all of it. */
export function shortenedLabel(value: string, kind: DisplayKind) {
  if (kind === 'path') return { short: shortenPath(value), full: value.trim() };
  return {
    short: shorten(value, kind),
    full: normalizeDigest(value.trim()),
  };
}

/**
 * `spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01`
 * becomes `clinic.conf-apps.superprotocol.dev · node · 7f3a 0b1c 2d3e`.
 * The instance segment is dropped: it changes on every process start and tells a
 * viewer nothing the digest does not.
 */
export function formatSpiffeId(id: string): string {
  const withoutScheme = id.replace(/^spiffe:\/\//, '');
  const [trustDomain, ...segments] = withoutScheme.split('/');
  const role = segments[1];
  const digest = segments[2];
  if (!role || !digest) return trustDomain;
  return `${trustDomain} · ${role} · ${shorten(digest, 'digest')}`;
}

/**
 * A count that left a perimeter is never exact. `40–60` with an en dash, or the
 * suppression notice when the count fell under k.
 */
export function formatCohortSize(
  size: { kind: 'range'; low: number; high: number } | { kind: 'suppressed'; k: number },
): string {
  return size.kind === 'range'
    ? `${size.low.toLocaleString('en-US')}–${size.high.toLocaleString('en-US')}`
    : `suppressed (below k=${size.k})`;
}

/**
 * A share that left a perimeter, as a percentage range: `30–40%`.
 *
 * The message carries the share as a fraction of 1, bucketed by the egress gateway to the
 * admitted share width. Rounded to whole percentage points for the screen, which is a narrower
 * claim than the bucket it came from and never a wider one — `0.30000000000000004` is what a
 * fraction arithmetic produces and not a number any gateway decided.
 */
export function formatShareRange(share: { low: number; high: number }): string {
  const percent = (value: number) => Math.round(value * 100);
  return `${percent(share.low)}–${percent(share.high)}%`;
}

/** Elapsed seconds as the header's UTC-anchored stopwatch: `00:42`, `01:30`, `1:02:03`. */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/** `2026-12-27T14:03:11Z` — the only timestamp format on screen. */
export function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}
