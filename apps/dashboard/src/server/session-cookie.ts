/**
 * The name of the cookie that references a server-side session, on its own.
 *
 * On its own because the middleware reads it. Next runs middleware on the edge
 * runtime, which has no `node:crypto` and no `node:fs`, and the session store
 * itself has both — it mints identifiers and reads the pack for the client
 * secret. A middleware that imported the store would pull the whole OIDC client
 * into a runtime that cannot run it, and the build says so rather than failing
 * at the door.
 *
 * It is also the one thing the middleware is allowed to know. Whether a cookie
 * names a live session is the store's answer, in the Node.js runtime, where the
 * tokens are (`session.ts`).
 */
export const SESSION_COOKIE = 'cohort_console_session';

/**
 * The cookie that binds a callback to the browser that started the sign-in.
 *
 * Separate from the session cookie because it has a different life: it is set at
 * `/auth/login`, lives ten minutes, is scoped to `/auth`, and is cleared the
 * moment the callback redeems it. Without it a `state` is a bearer value —
 * anybody who can hand a victim a finished callback URL signs that victim in as
 * themselves (RFC 6749 §10.12; CTO review of PR #97).
 */
export const PENDING_COOKIE = 'cohort_console_pending';
