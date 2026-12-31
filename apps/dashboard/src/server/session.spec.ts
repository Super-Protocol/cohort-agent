import { beforeEach, describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import {
  clearedPendingCookie,
  clearedSessionCookie,
  createSession,
  endSession,
  forgetAllSessions,
  PENDING_COOKIE,
  pendingCookie,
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
  it('is redeemed by its state exactly once, by the browser that started it', () => {
    const browser = rememberPendingSignIn({ state: 's1', nonce: 'n1', codeVerifier: 'v1', next: '/console' });

    expect(takePendingSignIn('s1', browser)).toMatchObject({ nonce: 'n1', codeVerifier: 'v1', next: '/console' });
    // A `state` that could be redeemed twice is a `state` that binds nothing.
    expect(takePendingSignIn('s1', browser)).toBeUndefined();
  });

  it('is unknown for a state nobody here issued', () => {
    expect(takePendingSignIn('never-issued', 'anything')).toBeUndefined();
    expect(takePendingSignIn(null, 'anything')).toBeUndefined();
  });

  /**
   * Login CSRF (RFC 6749 §10.12; CTO review of PR #97).
   *
   * The attack is not a stolen code: it is a **finished** callback URL. An
   * attacker starts a sign-in on this console, completes it at the provider with
   * their own account, and sends the victim the resulting
   * `/auth/callback?code=…&state=…`. Without a browser binding the victim's
   * browser redeems it and is signed in as the attacker — every change the victim
   * then makes is recorded against the attacker's subject hash, and every record
   * the victim reads is the attacker's organization's. PKCE does not help,
   * because the verifier is server-side under the same `state`.
   */
  it('refuses a callback from a browser that did not start the request', () => {
    rememberPendingSignIn({ state: 's2', nonce: 'n2', codeVerifier: 'v2', next: '/console' });

    // The victim's browser has the URL, so it has the `state`, and it has no
    // cookie for it — or one from a sign-in of its own.
    expect(takePendingSignIn('s2', undefined)).toBeUndefined();
    expect(takePendingSignIn('s2', 'a-binding-from-another-sign-in')).toBeUndefined();
  });

  it('burns the state even when the binding fails, so a second attempt has nothing', () => {
    const browser = rememberPendingSignIn({ state: 's3', nonce: 'n3', codeVerifier: 'v3', next: '/' });

    expect(takePendingSignIn('s3', 'wrong')).toBeUndefined();
    /* The code in that URL was issued for somebody else's sign-in; the browser
       holding it should start its own rather than be able to retry with the
       cookie it eventually gets. */
    expect(takePendingSignIn('s3', browser)).toBeUndefined();
  });

  it('gives every request a binding of its own', () => {
    const first = rememberPendingSignIn({ state: 'a', nonce: 'n', codeVerifier: 'v', next: '/' });
    const second = rememberPendingSignIn({ state: 'b', nonce: 'n', codeVerifier: 'v', next: '/' });

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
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

  describe('the one that binds a callback to this browser', () => {
    it('is HttpOnly, scoped to /auth and short-lived', () => {
      const header = pendingCookie('a-binding', CONFIG);

      expect(header).toContain(`${PENDING_COOKIE}=a-binding`);
      expect(header).toContain('HttpOnly');
      // Lax, because the provider sends the browser back with a top-level GET and
      // a Strict cookie is not sent on one — the callback would have nothing to
      // check against.
      expect(header).toContain('SameSite=Lax');
      expect(header).toContain('Path=/auth');
      expect(header).toContain('Max-Age=600');
    });

    it('is cleared on the same path, or the next callback presents a stale one', () => {
      const header = clearedPendingCookie(CONFIG);

      expect(header).toContain('Max-Age=0');
      expect(header).toContain('Path=/auth');
    });
  });
});
