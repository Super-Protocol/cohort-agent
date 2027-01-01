import {
  type ConsoleSessionTemplate,
  consoleSessionTemplateSchema,
  nodeSessionSchema,
  type SessionList,
  type SessionStart,
  type SessionStopped,
  sessionListSchema,
  sessionStartSchema,
  sessionStoppedSchema,
} from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { type Written, write } from './console-write';
import { readDocument } from './node-source';

/**
 * The sessions screen's half of the node's console surface (ADR-010 §5.1,
 * SUP-1403 endpoints, SUP-1420 mount).
 *
 * Two reads and two writes, all on the node's loopback address, all carrying the
 * person's own access token.
 *
 * | Route | Role | Fills |
 * |---|---|---|
 * | `GET /internal/console/sessions` | viewer | the list, one row per store this node holds |
 * | `GET /internal/console/sessions/template` | viewer | what a start may be built out of |
 * | `POST /internal/console/sessions` | **operator** | a session: minted, signed, recorded, act in flight |
 * | `POST /internal/console/sessions/<id>/stop` | **operator** | the agreements closed and `session.stopped` |
 *
 * ## Why a start is a write and not a read of a started session
 *
 * The node answers 202: by the time it replies the id is minted, the document is
 * signed and `session.started` is in that session's own store — but the act runs
 * off the request, because a handshake per laboratory plus a model call per note
 * is minutes of work. So what this relays is an id and what happened under it is
 * read off the receipt stream of that id, which is the Session Room. The same
 * `console-write.ts` carries it as every other write on this surface, for the one
 * reason that module exists: a 422 naming the field, a 403 naming the role, and a
 * start whose answer was lost are three different screens.
 *
 * ## The two refusals that are a session's own
 *
 * A stop is refused two ways nothing else on this surface is, and neither is a
 * screen being stale: 409 `bootstrap-session` for the session this deployment
 * falls back to, which cannot end while everything unbound still files into it,
 * and 404 `unknown-session` for an id this node holds no store for. Both are
 * named in {@link WriteRefused} rather than folded into the conflict a bare 409
 * would mean, because the screen for each is the node's own sentence.
 *
 * ## What this container does not do
 *
 * It does not check the role, and it does not check a parameter against the
 * signed set. Both are the node's — `@RequiresRole('operator')` on the route and
 * `ConsoleSessionsService.#check` inside it — and a copy of either here would be
 * a second enforcement point that can drift from the first. The template above
 * exists precisely so the screen can *offer* what the node would admit without
 * anybody holding a second catalogue.
 */

/**
 * `GET /internal/session` — which session the Session Room is about.
 *
 * The id and nothing else. The room is drawn from this document, and which
 * session it is about is a rule only the node holds: the newest **published**
 * session it has written a receipt in, which is not the same as the newest row of
 * the list — a session a caller opened and this node then DECLINED has a receipt
 * and is published by nothing. So the list's own first row is not the room's
 * session, and a row linked on that assumption would open somebody else's
 * (SUP-1344, SUP-1420).
 *
 * `null` before the first receipt, where there is no room to open.
 */
export async function readRoomSessionId(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  const session = await readDocument(
    new URL('/internal/session', config.nodeUrl),
    nodeSessionSchema.parse.bind(nodeSessionSchema),
    config,
    fetcher,
    accessToken,
  );
  return session?.sessionId ?? null;
}

/** `GET /internal/console/sessions` — the sessions this node holds, newest first. */
export async function readSessionList(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<SessionList | null> {
  return await readDocument(
    new URL('/internal/console/sessions', config.nodeUrl),
    sessionListSchema.parse.bind(sessionListSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `GET /internal/console/sessions/template` — what a start may be built out of.
 *
 * `null` for a node that did not answer, which is a screen with the list on it
 * and no form: a form drawn against an absent catalogue would be a form offering
 * whatever the browser last remembered, on the one surface whose claim is that
 * every option is one the signed set permits.
 */
export async function readSessionTemplate(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ConsoleSessionTemplate | null> {
  return await readDocument(
    new URL('/internal/console/sessions/template', config.nodeUrl),
    consoleSessionTemplateSchema.parse.bind(consoleSessionTemplateSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `POST /internal/console/sessions` — a session, started with stated parameters.
 *
 * 202: the id is minted and the document is signed, and the act it opened is
 * still running when this answers. A bare 409 cannot reach here — a start takes
 * no base generation — so the conflict a status-less one would mean is the shared
 * counter, which is what every other write on this surface re-reads against.
 */
export async function startSession(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<SessionStart>> {
  return await write(
    new URL('/internal/console/sessions', config.nodeUrl),
    body,
    accessToken,
    sessionStartSchema.parse.bind(sessionStartSchema),
    fetcher,
    'stale-generation',
  );
}

/**
 * `POST /internal/console/sessions/<id>/stop` — the agreements closed, and the
 * end recorded.
 *
 * The session id is encoded into the path rather than carried in a body, because
 * that is the route the node serves; a status-less 409 from it is the bootstrap
 * session, which is the only state a well-formed stop of an id this node holds
 * can be refused in.
 */
export async function stopSession(
  config: DashboardConfig,
  accessToken: string,
  sessionId: string,
  fetcher: typeof fetch = fetch,
): Promise<Written<SessionStopped>> {
  return await write(
    new URL(`/internal/console/sessions/${encodeURIComponent(sessionId)}/stop`, config.nodeUrl),
    {},
    accessToken,
    sessionStoppedSchema.parse.bind(sessionStoppedSchema),
    fetcher,
    'bootstrap-session',
  );
}
