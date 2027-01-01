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

import type { DownloadRefusal } from '@/components/operator/OrganizationPage';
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
   * No document came back, and what is known about why.
   *
   * `reason` and `http` are the node's own sentence and the code the relay
   * answered with, carried rather than dropped for the one answer on this surface
   * that has nowhere else to put them: a refused **download** has no panel above
   * it saying what the node checks, so the node's line is the whole message
   * (SUP-1447). Both are absent where the relay itself did not answer, which is
   * this container and not the node, and the screens say so.
   */
  | { kind: 'unavailable'; reason?: string; http?: number };

/** One write to a console relay route, with the node's own refusal kept whole. */
export async function post(path: string, body: unknown): Promise<Written> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.ok) return { kind: 'ok', body: await response.json() };
  return await answeredBy(response);
}

/**
 * Which answer a refused console request came back as, read once for every verb.
 *
 * It was `post`'s second half until SUP-1447 put a **read** through the same
 * door: the archive download is refused with the same `WriteRefused` body a write
 * is, and a second reading of it here would be the one that drifted — the screen
 * for a 403 `stale-auth` is the step-up and the screen for a 403 `role` is the
 * page without the control on it, and telling them apart twice is telling them
 * apart differently eventually.
 */
async function answeredBy(response: Response): Promise<Exclude<Written, { kind: 'ok' }>> {
  const refused = (await response.json().catch(() => ({}))) as {
    status?: string;
    reason?: string;
    field?: string;
    requiredRole?: string;
    currentGeneration?: number;
  };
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
  return {
    kind: 'unavailable',
    ...(refused.reason === undefined ? {} : { reason: refused.reason }),
    http: response.status,
  };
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
 * Still the `href` of a real anchor and not only the argument of a `fetch`: with
 * no JavaScript on the page the browser follows it and `content-disposition`
 * saves the file, which is what the published download was and stays (SUP-1447).
 * {@link exportArchive} is the enhancement on top of that link, and the reason
 * there is one is {@link downloadRefusalOf}.
 */
export function exportHref(includePrivate: boolean): string {
  return includePrivate ? '/api/console/export?includePrivate=true' : '/api/console/export';
}

/**
 * The archive as bytes, or the answer that came instead.
 *
 * The refusal half is {@link Written}'s own, not a shape of this function's: a
 * refused download and a refused apply are the same answer and the screen that
 * draws each maps it itself — `refusalOf` for an apply, {@link downloadRefusalOf}
 * for a download (CTO decision on SUP-1447, constraint 1).
 */
export type Exported = { kind: 'ok'; blob: Blob; filename: string } | Exclude<Written, { kind: 'ok' }>;

/**
 * `GET /api/console/export` — the archive, fetched so that a refusal of it has
 * somewhere to go (SUP-1447).
 *
 * Takes `includePrivate` rather than the href, so that the two downloads and the
 * link they are still drawn as name the same route through {@link exportHref}
 * once (CTO decision on SUP-1447, constraint 1).
 *
 * ## Why this is a `fetch` now and was a navigation until 0.2.2
 *
 * Until SUP-1447 both downloads were an `<a href download>` and nothing else. The
 * browser follows such a link, and on any answer that is not 200 it follows it
 * into nothing: the screen stays on `/console/settings`, no file appears and no
 * message does either. QA measured exactly that against SUP-1445's 500 — *the
 * officer clicks and nothing happens* — and it was true of **every** refusal of
 * that control, not only of that one. The relay has had the answer all along
 * (`refusedAnswer`, the same `WriteRefused` body every write on this surface
 * draws a panel from); nothing in a `download` navigation comes back to React to
 * read it.
 *
 * ## What it costs, and why that is the right trade after all
 *
 * The decision recorded here until now was that a `fetch` + `Blob` buys the
 * refusal at the price of holding the whole archive in the browser's memory.
 * That price is real — 637 kB on the largest recording organization today, and it
 * grows with the chain and the ledger. What settles it is the other half of the
 * same card: the **import** already reads an archive of the same size into a
 * JavaScript string and parses it (`JSON.parse(await archive.text())`), which
 * costs strictly more than a `Blob` of those bytes — a UTF-16 string plus the
 * whole object graph, against one immutable buffer. This container has therefore
 * already accepted a larger cost, in a shipped flow, for the same file travelling
 * the other way. Holding it once on the way out is not a new class of cost, and a
 * download an officer cannot see fail is.
 *
 * The saved file keeps the name it had: the relay composes it (`filenameOf`) and
 * sends it in `content-disposition`, and this reads that same header back. The
 * node serves the document and says nothing about what it is for, so the name was
 * never the node's to decide.
 *
 * No DOM here. Putting the bytes on the disk is an object URL and a synthetic
 * anchor click, which belongs to the screen's container — and keeping it out
 * leaves this function a plain answer a unit test can read in Node.
 */
export async function exportArchive(includePrivate: boolean): Promise<Exported> {
  let response: Response;
  try {
    response = await fetch(exportHref(includePrivate), { cache: 'no-store' });
  } catch {
    /* The relay itself did not answer, which is this container and not the node:
       no status and no sentence, and the screen says whose silence it is. */
    return { kind: 'unavailable' };
  }
  if (!response.ok) return await answeredBy(response);

  return {
    kind: 'ok',
    blob: await response.blob(),
    filename: filenameFrom(response.headers.get('content-disposition')),
  };
}

/**
 * The refusal a download is drawn as.
 *
 * Three states and not the six a settings apply has, because three is what a
 * **read** of this route can come back as and a branch for a state the node
 * cannot produce is a branch nobody will ever see fail. A 409 is a screen drawn
 * against a generation that moved, which an export is never drawn against; a 422
 * names a field of a document, and a download sends none; `state` is about a
 * session. All three fall to `unserved`, whose sentence is true of them.
 */
export function downloadRefusalOf(answer: Exclude<Written, { kind: 'ok' }>): DownloadRefusal {
  if (answer.kind === 'stale-auth') return { kind: 'stale-auth' };
  if (answer.kind === 'role') {
    return { kind: 'forbidden', ...(answer.requiredRole === undefined ? {} : { requiredRole: answer.requiredRole }) };
  }
  if (answer.kind === 'unavailable') {
    return {
      kind: 'unserved',
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer.http === undefined ? {} : { http: answer.http }),
    };
  }
  /* A 409, a 422 or a session's state on a `GET` of this route — which the node
     does not answer it with. The sentence `unserved` carries is true of any of
     them and the node's own line is printed under it, so an answer this build did
     not model is still readable. */
  return {
    kind: 'unserved',
    ...('reason' in answer && answer.reason !== undefined ? { reason: answer.reason } : {}),
  };
}

/**
 * What a saved archive is called where the relay named none.
 *
 * The relay always names it (`filenameOf`, which dates it and says which of the
 * two archives it is), so this is the name of last resort and not a second
 * opinion about it: a blob URL carries no name of its own, and an anchor with an
 * empty `download` saves a file called after a UUID.
 */
const ARCHIVE_FILENAME = 'cohort-agent-archive.json';

/**
 * The name the relay gave the file, read back off its own header.
 *
 * Only the quoted `filename`: the relay composes one and quotes it, and an
 * `RFC 5987` `filename*` would be a parser for a header this container writes
 * itself.
 */
function filenameFrom(disposition: string | null): string {
  if (disposition === null) return ARCHIVE_FILENAME;
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? ARCHIVE_FILENAME;
}

/**
 * `POST /api/console/import` — the archive, back in force.
 *
 * The document is sent as the officer's file parsed once and no further: the node
 * is the only parser whose answer matters, and a schema here would answer about a
 * field before the enforcement point had a chance to name it.
 */
export async function importArchive(archive: unknown): Promise<Written> {
  return await post('/api/console/import', archive);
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
  return { kind: 'failed' };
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
