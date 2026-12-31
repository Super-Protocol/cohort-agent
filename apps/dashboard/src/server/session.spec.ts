import { beforeEach, describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import {
  clearedSessionCookie,
  createSession,
  endSession,
  forgetAllSessions,
  rememberPendingSignIn,
  SESSION_COOKIE,
  sessionCookie,
  takePendingSignIn,
} from './session';

/**
 * The server-side session, which is where the tokens are (ADR-010 §1.1).
 *
 * Two properties are worth a unit test rather than a browser: a `state` may be
 * redeemed once, and the cookie carries an opaque identifier with the three
 * attributes that keep it out of browser JavaScript.
 */
const CONFIG: DashboardConfig = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: [],
  order: [],
  pollIntervalMs: 1_000,
  requestTimeoutMs: 2_000,
};

const TOKENS = {
  accessToken: 'ey.an-access-token',
  idToken: 'ey.an-id-token',
  refreshToken: 'a-refresh-token',
  expiresAt: Date.now() + 300_000,
};

beforeEach(() => {
  forgetAllSessions();
});

describe('an authorization request in flight', () => {
  it('is redeemed by its state exactly once', () => {
    rememberPendingSignIn({ state: 's1', nonce: 'n1', codeVerifier: 'v1', next: '/console' });

    expect(takePendingSignIn('s1')).toMatchObject({ nonce: 'n1', codeVerifier: 'v1', next: '/console' });
    // A `state` that could be redeemed twice would stop binding a callback to
    // the browser that started it.
    expect(takePendingSignIn('s1')).toBeUndefined();
  });

  it('is unknown for a callback this browser never started', () => {
    expect(takePendingSignIn('never-issued')).toBeUndefined();
    expect(takePendingSignIn(null)).toBeUndefined();
  });
});

describe('a session', () => {
  it('is referenced by an opaque identifier and nothing else', () => {
    const session = createSession({ tokens: TOKENS, subject: 'sub' });

    expect(session.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Not derived from anything about the person: an identifier that encoded the
    // subject would be a claim in a cookie, which is what the server-side session
    // exists to avoid.
    expect(session.id).not.toContain('sub');
  });

  it('is gone once it is ended, and ending it twice is not an error', () => {
    const session = createSession({ tokens: TOKENS, subject: 'sub' });

    expect(endSession(session.id)?.subject).toBe('sub');
    expect(endSession(session.id)).toBeUndefined();
    expect(endSession(undefined)).toBeUndefined();
  });
});

describe('the cookie', () => {
  it('is HttpOnly, SameSite=Lax and Secure, and carries no token', () => {
    const header = sessionCookie('an-identifier', CONFIG);

    expect(header).toContain(`${SESSION_COOKIE}=an-identifier`);
    expect(header).toContain('HttpOnly');
    // Lax and not Strict: the provider sends the browser back with a top-level
    // GET, and a Strict cookie is not sent on one — the callback would then have
    // no session to attach to.
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Secure');
    expect(header).not.toContain(TOKENS.accessToken);
  });

  it('drops Secure only where a suite asked for it, never by default', () => {
    expect(sessionCookie('x', { ...CONFIG, secureCookies: false })).not.toContain('Secure');
    // Absent is secure: a deployment is served over TLS, and the awkward spelling
    // is the point — a value named `insecure` is one a reviewer notices.
    expect(sessionCookie('x', CONFIG)).toContain('Secure');
  });

  it('is cleared with the same attributes, or the browser keeps the old one', () => {
    const header = clearedSessionCookie(CONFIG);

    expect(header).toContain('Max-Age=0');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Path=/');
  });
});
