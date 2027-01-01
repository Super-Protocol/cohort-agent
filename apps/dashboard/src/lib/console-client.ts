import type {
  ConsoleDataSources,
  ConsolePeers,
  ConsoleSessionTemplate,
  ConsoleSettings,
  Ledger,
  PeerInspect,
  PeersApply,
  RootImport,
  SessionList,
  SessionParameters,
  SettingsSection,
} from '@cohort-agent/schemas';

import type { SectionRefusal } from '@/components/operator/SettingsControl';
import type { Role } from '@/lib/operator';

/**
 * The browser's half of the settings conversation (ADR-010 §5.2–5.5, SUP-1405).
 *
 * The three screens re-read and write through this container's own relay routes,
 * which hold the session and forward the person's access token; the browser holds
 * none. What this module is for is the one thing that must be the same on all
 * three screens: **which answer a write came back as**, named by what the screen
 * has to do about it rather than by its status code.
 *
 * `role` and `unauthorized` are both a 403 and they are two different facts: the
 * node accepted this person and will not let them do this, against the node no
 * longer accepting their token at all. The relay keeps the node's own `reason`
 * for exactly this — `stale-auth` is the second, and is what the officer's
 * step-up answers — and collapsing the two would tell somebody their sign-in had
 * expired about a sign-in that is working.
 */
export type Written =
  | { kind: 'ok'; body: unknown }
  | { kind: 'uncheckable'; reason?: string; field?: string }
  | { kind: 'stale'; currentGeneration?: number }
  | { kind: 'role'; requiredRole?: Role }
  | { kind: 'stale-auth' }
  /**
   * The node holds this id and refuses the act in the state it is in
   * (ADR-010 §5.1, SUP-1420).
   *
   * Stopping the session this deployment falls back to, and stopping an id this
   * node holds no store for. Its own kind rather than a `stale`, because `stale`
   * says *the screen was drawn against a state that has moved, re-read it* and
   * neither of these moved: the node answered with a fact about the session, and
   * the fact is what the screen shows.
   */
  | { kind: 'state'; reason?: string }
  /**
   * The request was refused for its size, before anything parsed it
   * (SUP-1446).
   *
   * The archive import is the one write on this surface large enough to meet a
   * body ceiling, and the ceiling it met on the stand was the **ingress**'s, in
   * front of the node: nginx's own 1 MB default, which an archive crosses after
   * about six applied generations. It is its own kind and not an `unavailable`
   * because the two say opposite things — `unavailable` is a write that may have
   * landed with its answer lost, and this one never reached the node at all.
   *
   * `reason` is the node's own sentence where the node is what refused: its body
   * parser answers *request entity too large* over an archive above
   * `JSON_BODY_LIMIT`. Its absence is the fact that matters — a refusal for size
   * with no sentence behind it came from a hop in front of the node.
   */
  | { kind: 'too-large'; reason?: string }
  /**
   * Nothing came back, or what came back was not the node's answer at all.
   *
   * `http` is the status code where there was one — an ingress 413 has its own
   * kind above, but a gateway 502, a proxy 504 and a balancer 503 all arrive
   * here carrying somebody else's HTML, and the screen says which rather than
   * attributing the silence to the node (SUP-1446). It is absent for a request
   * that never produced a response: a connection refused, a reset mid-upload, or
   * the ceiling below.
   */
  | { kind: 'unavailable'; http?: number };

/**
 * How long the browser waits for a relay route to answer.
 *
 * `fetch` has no timeout of its own, and a request that never answers is the one
 * failure this surface cannot draw: the screen sits on *the node is verifying*
 * with no receipt, no refusal and nothing to press, which is what an officer
 * reported as the screen showing nothing (SUP-1446). So every write gets a
 * ceiling, and crossing it is an answer — `unavailable`, whose panel says the
 * write may have landed and offers the re-read, because at a timeout that is
 * exactly what is true.
 *
 * The figure is the server relay's own ceiling plus a margin, never below it: the
 * relay gives an apply 30 s (`WRITE_TIMEOUT_MS`) and an import 120 s
 * (`IMPORT_TIMEOUT_MS`), and a browser that gave up first would discard an answer
 * the server was still going to send.
 */
export const POST_TIMEOUT_MS = 35_000;
export const IMPORT_POST_TIMEOUT_MS = 150_000;

/** One write to a console relay route, with the node's own refusal kept whole. */
export async function post(path: string, body: unknown, timeoutMs: number = POST_TIMEOUT_MS): Promise<Written> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.ok) return { kind: 'ok', body: await response.json() };

  /* A refusal that is not JSON at all is not this surface's: every route of it
     answers `Response.json`, so an HTML body came from something in front of the
     node — the ingress, a gateway, a proxy — and the node was never heard from
     (SUP-1446). It is kept as the absence it is rather than read as an empty
     document, because the status code is still the node's surface's code and the
     answers below are still the right ones for it; what changes is only that the
     last of them can say who answered. */
  const answered = (await response.json().catch(() => undefined)) as
    | {
        status?: string;
        reason?: string;
        field?: string;
        requiredRole?: string;
        currentGeneration?: number;
      }
    | undefined;
  const refused = answered ?? {};

  /* Refused for its size, by the ingress in front of the node or by the node's
     own body parser, and the screen draws the same thing for both: nothing was
     applied, nothing could have landed, and the remedy is a smaller archive or a
     deployment whose ceiling is higher — never a re-read. */
  if (response.status === 413 || refused.status === 'too-large') {
    return { kind: 'too-large', ...(typeof refused.reason === 'string' ? { reason: refused.reason } : {}) };
  }
  /* Two answers the node gives about a session's own state, each with its own
     sentence and neither of them a re-read (§5.1): the bootstrap session cannot
     end while everything unbound still files into it, and an id this node holds no
     store for is a stop against nothing. They are told apart by the node's own
     `status`, which is why `console-write.ts` relays it rather than the code
     alone. */
  if (refused.status === 'bootstrap-session' || refused.status === 'unknown-session') {
    return { kind: 'state', ...(refused.reason === undefined ? {} : { reason: refused.reason }) };
  }
  if (response.status === 409) {
    return {
      kind: 'stale',
      ...(refused.currentGeneration === undefined ? {} : { currentGeneration: refused.currentGeneration }),
    };
  }
  if (response.status === 422 || response.status === 400) {
    return {
      kind: 'uncheckable',
      ...(refused.reason === undefined ? {} : { reason: refused.reason }),
      ...(refused.field === undefined ? {} : { field: refused.field }),
    };
  }
  /* The node answers two kinds of 403 with a role on it and they are two
     different facts, so they are kept apart here rather than folded together
     (ADR-010 §1.2, §6):

     - `role` — it accepted this token and will not let this person do this. The
       screen for that is the page without the control on it.
     - `stale-auth` — it accepted this person *and* wants them to prove who they
       are again before it signs, because an officer section needs an
       authentication inside ten minutes. Nothing was applied and nothing could
       have landed, so the next step is the step-up and never a re-read.

     A 401 shares the second state: the dashboard's own session is gone, nothing
     of this person's reached the node, and the remedy is the same sign-in. */
  if (response.status === 403 && refused.reason === 'role') {
    return { kind: 'role', ...(isRole(refused.requiredRole) ? { requiredRole: refused.requiredRole } : {}) };
  }
  if (response.status === 401 || response.status === 403) return { kind: 'stale-auth' };
  /* Whatever is left, with the code where the body was not this surface's: a 502
     from a gateway, a 504 from a proxy, a 503 from a balancer. A refusal the
     relay itself wrote carries no code, because that one *is* the node's answer
     relayed and the panel's own sentence already says so. */
  return { kind: 'unavailable', ...(answered === undefined ? { http: response.status } : {}) };
}

/** `POST /api/console/settings/apply` — one section, with the generation it was drawn against. */
export async function applySection(args: {
  section: SettingsSection;
  value: unknown;
  baseGeneration: number;
  reason: string;
}): Promise<Written> {
  return await post('/api/console/settings/apply', args);
}

/**
 * `POST /api/console/peers/inspect` — what a host is running, nothing applied.
 *
 * A write on this side of the wire and a read on the other, which is the shape
 * the answer needs rather than a contradiction: the node applies nothing, and a
 * host that did not answer, an operator refused by the route and a step-up are
 * three different states this screen draws — which is what {@link Written}
 * carries and an absent document would have collapsed.
 */
export async function inspectPeer(request: PeerInspect): Promise<Written> {
  return await post('/api/console/peers/inspect', request);
}

/** `POST /api/console/peers/apply` — add, approve, revoke: one generation, one receipt. */
export async function applyPeers(change: PeersApply): Promise<Written> {
  return await post('/api/console/peers/apply', change);
}

/**
 * `POST /api/console/roots/import` — the pinned-root document, forwarded whole.
 *
 * The console reads four fields of it to show the officer what they chose and
 * sends every byte of it unchanged: the shape, the fingerprint against the
 * certificate and the pin-time verdict are the node's to check, and it cannot
 * re-verify the quote either (ADR-010 §4.4).
 */
export async function importRoot(request: RootImport): Promise<Written> {
  return await post('/api/console/roots/import', request);
}

/** `POST /api/console/keys/rotate`. */
export async function rotateSigningKey(reason: string): Promise<Written> {
  return await post('/api/console/keys/rotate', { reason });
}

/**
 * Where the archive is downloaded from (ADR-010 §3.7, SUP-1429).
 *
 * A link and not a `fetch`: what an officer wants is a file on their disk, and
 * the relay answers with `content-disposition` so the browser saves it and the
 * screen stays where it was. Reading a 16 MB archive into a `Blob` here to
 * produce the same download would be this container holding the whole file in
 * memory for nothing.
 */
export function exportHref(includePrivate: boolean): string {
  return includePrivate ? '/api/console/export?includePrivate=true' : '/api/console/export';
}

/**
 * `POST /api/console/import` — the archive, back in force.
 *
 * The document is sent as the officer's file parsed once and no further: the node
 * is the only parser whose answer matters, and a schema here would answer about a
 * field before the enforcement point had a chance to name it.
 */
export async function importArchive(archive: unknown): Promise<Written> {
  /* The one write whose ceiling is not an apply's: the node holds every key to
     its thumbprint, checks every record's signature and walks both chains before
     it answers, which the relay gives 120 s (`IMPORT_TIMEOUT_MS`). */
  return await post('/api/console/import', archive, IMPORT_POST_TIMEOUT_MS);
}

/**
 * The refusal a screen draws for this answer.
 *
 * Only `unavailable` lands on `failed`, and that is the point: `failed` says the
 * node may not have answered and an apply whose answer was lost may have landed,
 * which is true of exactly one of these. A `stale-auth` refusal **is** an answer
 * — the node refused, nothing was applied, and nothing could have landed — so it
 * gets its own state, whose next step is the step-up rather than a re-read
 * (CTO review of PR #110).
 */
export function refusalOf(answer: Exclude<Written, { kind: 'ok' }>): SectionRefusal {
  if (answer.kind === 'stale') return { kind: 'stale' };
  /* Refused for its size in front of the node, which `failed` would describe
     backwards: nothing was parsed, nothing was applied, and the re-read it offers
     would show the generation that was already in force (SUP-1446). */
  if (answer.kind === 'too-large') {
    return { kind: 'too-large', ...(answer.reason === undefined ? {} : { reason: answer.reason }) };
  }
  if (answer.kind === 'stale-auth') return { kind: 'stale-auth' };
  if (answer.kind === 'state') {
    return { kind: 'state', ...(answer.reason === undefined ? {} : { reason: answer.reason }) };
  }
  if (answer.kind === 'uncheckable') {
    return {
      kind: 'uncheckable',
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer.field === undefined ? {} : { field: answer.field }),
    };
  }
  if (answer.kind === 'role') {
    return { kind: 'forbidden', ...(answer.requiredRole === undefined ? {} : { requiredRole: answer.requiredRole }) };
  }
  /* `http` where something in front of the node answered with a document that was
     not the node's. The panel still says the write may have landed — over a 502 or
     a 504 it may well have — and names the code, so the sentence is about the
     hop that answered rather than about a node that was never heard from. */
  return { kind: 'failed', ...(answer.http === undefined ? {} : { http: answer.http }) };
}

/** `GET /api/console/settings`, or nothing where the read did not answer. */
export async function readSettings(): Promise<ConsoleSettings | undefined> {
  return await read<ConsoleSettings>('/api/console/settings');
}

/**
 * `GET /api/console/peers` — the trust in force, what is open with each peer, and
 * the chain behind it.
 *
 * One read for four things that move together, which is why every re-read on the
 * peers screen is this one: an apply moves the generation, a 409 says it already
 * moved, and `open` — what a revoke would close — is counted by the very store the
 * revoke empties.
 */
export async function readPeers(): Promise<ConsolePeers | undefined> {
  return await read<ConsolePeers>('/api/console/peers');
}

/** `GET /api/console/ledger` — the signing key in force and the ones it succeeded. */
export async function readLedger(): Promise<Ledger | undefined> {
  return await read<Ledger>('/api/console/ledger');
}

/**
 * `GET /api/console/data-sources` — an operator's read.
 *
 * `undefined` for a viewer, whose role it is above, as well as for a node that
 * did not answer: both are a screen with no list on it, and which of the two it
 * is is answered by the role the screen already knows.
 */
export async function readDataSources(): Promise<ConsoleDataSources | undefined> {
  return await read<ConsoleDataSources>('/api/console/data-sources');
}

/* ------------------------------------------------------------------ sessions */

/**
 * `POST /api/console/sessions` — a session, with the parameters an operator
 * stated (ADR-010 §5.1).
 *
 * No `requestedBy`: who started a session is the token's subject, as an opaque
 * hash the node takes off the token it verified, and a name in this body would be
 * the one field §2.3 keeps out of the record appearing in the request that makes
 * it. `parameters` is absent for a start that runs the signed brief's own, which
 * is what the node does with a body that names none.
 */
export async function startSession(parameters?: SessionParameters): Promise<Written> {
  return await post('/api/console/sessions', parameters === undefined ? {} : { parameters });
}

/** `POST /api/console/sessions/<id>/stop` — the agreements closed, and the end recorded. */
export async function stopSession(sessionId: string): Promise<Written> {
  return await post(`/api/console/sessions/${encodeURIComponent(sessionId)}/stop`, {});
}

/** `GET /api/console/sessions` — the rows this node holds, newest first. */
export async function readSessionList(): Promise<SessionList | undefined> {
  return await read<SessionList>('/api/console/sessions');
}

/** `GET /api/console/sessions/template` — what a start may be built out of. */
export async function readSessionTemplate(): Promise<ConsoleSessionTemplate | undefined> {
  return await read<ConsoleSessionTemplate>('/api/console/sessions/template');
}

async function read<T>(path: string): Promise<T | undefined> {
  try {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) return undefined;
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
}

function isRole(value: string | undefined): value is Role {
  return value === 'officer' || value === 'operator' || value === 'viewer';
}
