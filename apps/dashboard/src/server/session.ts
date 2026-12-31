import type { IdentityProvider } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import {
  clientSecret,
  type Discovery,
  discover,
  OidcError,
  randomToken,
  readIdentityProvider,
  refreshTokens,
  type TokenSet,
} from './oidc';
import { SESSION_COOKIE } from './session-cookie';

/**
 * The server-side session: where the tokens live, which is not the browser
 * (ADR-010 §1.1).
 *
 * The cookie carries one opaque identifier and nothing else — no token, no
 * claim, not even a signed one — so a cross-site script that reads every cookie
 * on this origin reads a key to a table it cannot address. `HttpOnly` means it
 * cannot read even that.
 *
 * ## In memory, and why that is the right store here
 *
 * The chart runs `replicas: 1` with `strategy: Recreate`, because the node's
 * identity keys are generated in-process and non-extractable: a second replica
 * would publish a second set of keys on one hostname. There is therefore exactly
 * one dashboard process per organization and no second one to share a session
 * with. What it costs is that a restart signs everybody out — which is honest,
 * since a restart of this Pod is a new node session as well — and the sign-in
 * page a person lands on says so.
 */
export interface ConsoleSession {
  readonly id: string;
  readonly tokens: TokenSet;
  /** The subject of the ID token, kept for the logout hint and for nothing else. */
  readonly subject: string;
  /** `auth_time` of the ID token, in milliseconds, where the provider sent one. */
  readonly authTime?: number;
  readonly createdAt: number;
}

/** One authorization request in flight: the PKCE verifier and what it is for. */
interface PendingSignIn {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly next: string;
  readonly startedAt: number;
}

/**
 * How long an authorization request may stay in flight.
 *
 * It is the time a person spends on the provider's own login page, second factor
 * included, and not a second more: the verifier is what proves this browser began
 * the exchange, and one that outlived the page it belongs to would let a code
 * from an abandoned sign-in be redeemed later.
 */
const PENDING_TTL_MS = 10 * 60_000;

/** A session is dropped this long after its refresh token can no longer refresh it. */
const SESSION_TTL_MS = 12 * 60 * 60_000;

/** Refresh this far ahead of `exp`, so a forwarded token is never one the node refuses. */
const REFRESH_MARGIN_MS = 30_000;

const sessions = new Map<string, ConsoleSession>();
const pending = new Map<string, PendingSignIn>();

export function rememberPendingSignIn(request: Omit<PendingSignIn, 'startedAt'>): void {
  sweep();
  pending.set(request.state, { ...request, startedAt: Date.now() });
}

/**
 * Take the request this `state` belongs to, once.
 *
 * Once, because a `state` that could be redeemed twice is a `state` that no
 * longer binds a callback to the browser that started it.
 */
export function takePendingSignIn(state: string | null): PendingSignIn | undefined {
  if (state === null) return undefined;
  const found = pending.get(state);
  pending.delete(state);
  if (found === undefined || Date.now() - found.startedAt > PENDING_TTL_MS) return undefined;
  return found;
}

export function createSession(args: Omit<ConsoleSession, 'id' | 'createdAt'>): ConsoleSession {
  sweep();
  const session: ConsoleSession = { ...args, id: randomToken(), createdAt: Date.now() };
  sessions.set(session.id, session);
  return session;
}

export function endSession(id: string | undefined): ConsoleSession | undefined {
  if (id === undefined) return undefined;
  const session = sessions.get(id);
  sessions.delete(id);
  return session;
}

/** For the suites: a process that has signed nobody in. */
export function forgetAllSessions(): void {
  sessions.clear();
  pending.clear();
}

/**
 * What the console needs to serve one request: who is signed in, against which
 * provider, with a token the node will still accept.
 *
 * `provider === null` is a deployment whose pack names none: there is no door,
 * and every screen behaves as it did before stage 2.
 */
export interface SessionContext {
  readonly provider: IdentityProvider | null;
  readonly session: ConsoleSession | null;
  /** The access token to forward to the node, or `undefined`. */
  readonly accessToken?: string;
}

/**
 * The session a request arrives with, refreshed if it is about to expire.
 *
 * This is the "silent refresh" of ADR-010 §1.5, and it is on the **server**: the
 * browser holds no token to refresh, so the refresh happens where the refresh
 * token is. A session whose refresh token can no longer refresh it is ended here
 * rather than being forwarded to the node and refused there — the answer a person
 * needs is the sign-in page, not a 401 under a screen.
 */
export async function sessionContext(
  cookie: string | undefined,
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
): Promise<SessionContext> {
  const provider = await readIdentityProvider(config, fetcher).catch(() => null);
  if (provider === null) return { provider: null, session: null };

  const existing = cookie === undefined ? undefined : sessions.get(cookie);
  if (existing === undefined) return { provider, session: null };
  if (existing.tokens.expiresAt - REFRESH_MARGIN_MS > Date.now()) {
    return { provider, session: existing, accessToken: existing.tokens.accessToken };
  }

  const refreshToken = existing.tokens.refreshToken;
  if (refreshToken === undefined) {
    sessions.delete(existing.id);
    return { provider, session: null };
  }
  try {
    const discovery = await discover(provider, fetcher);
    const tokens = await refreshTokens(discovery, provider, { refreshToken, ...(await secretOf(config)) }, fetcher);
    // The refreshed set keeps `auth_time`: nobody authenticated again, and an
    // officer's step-up must not be satisfied by a refresh (§6).
    const refreshed: ConsoleSession = { ...existing, tokens };
    sessions.set(existing.id, refreshed);
    return { provider, session: refreshed, accessToken: tokens.accessToken };
  } catch (cause) {
    if (!(cause instanceof OidcError)) throw cause;
    sessions.delete(existing.id);
    return { provider, session: null };
  }
}

/** The client secret as the token calls take it, or nothing for a public client. */
export async function secretOf(config: DashboardConfig): Promise<{ clientSecret?: string }> {
  const secret = await clientSecret(config);
  return secret === undefined ? {} : { clientSecret: secret };
}

/** The discovery document, for a route that already holds the provider. */
export async function discoveryFor(provider: IdentityProvider, fetcher: typeof fetch = fetch): Promise<Discovery> {
  return await discover(provider, fetcher);
}

/** `Set-Cookie` for a session, and for ending one. */
export { SESSION_COOKIE };

export function sessionCookie(id: string, config: DashboardConfig): string {
  return [
    `${SESSION_COOKIE}=${id}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    ...(config.secureCookies === false ? [] : ['Secure']),
  ].join('; ');
}

export function clearedSessionCookie(config: DashboardConfig): string {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    ...(config.secureCookies === false ? [] : ['Secure']),
  ].join('; ');
}

function sweep(): void {
  const now = Date.now();
  for (const [state, request] of pending) {
    if (now - request.startedAt > PENDING_TTL_MS) pending.delete(state);
  }
  for (const [id, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(id);
  }
}
