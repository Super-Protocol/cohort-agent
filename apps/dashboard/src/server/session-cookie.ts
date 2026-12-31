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
