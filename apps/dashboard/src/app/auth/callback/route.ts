import { cookies } from 'next/headers';

import { type DashboardConfig, loadDashboardConfig } from '@/server/config';
import { exchangeCode, OidcError, readIdentityProvider, verifyIdToken } from '@/server/oidc';
import {
  clearedPendingCookie,
  createSession,
  discoveryFor,
  PENDING_COOKIE,
  secretOf,
  sessionCookie,
  takePendingSignIn,
} from '@/server/session';

/**
 * Where the provider sends the browser back to, and the only place a code is
 * exchanged (ADR-010 §1.1).
 *
 * The exchange is a server-to-server call carrying the client secret and the PKCE
 * verifier this browser's own authorization request was built with. What comes
 * back is checked before anybody is signed in — the ID token's signature, issuer,
 * audience and `nonce` — and then kept in the server-side session. The browser
 * receives one opaque cookie.
 *
 * It is deliberately silent about which check failed. The sign-in screen draws
 * four different screens (SUP-1389) and this route distinguishes the two it can:
 * a provider that did not answer, and an answer that did not verify. Anything
 * finer would be this route telling a browser about the provider's internals.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const parameters = new URL(request.url).searchParams;

  const browser = (await cookies()).get(PENDING_COOKIE)?.value;

  // The provider refused before any code was issued — a cancelled login, a
  // consent that was not given. Not an error of this deployment's.
  if (parameters.get('error') !== null) return signInWith('signedOut', config);

  const pending = takePendingSignIn(parameters.get('state'), browser);
  const code = parameters.get('code');
  /* No pending request this browser may redeem: a `state` nobody here issued, one
     issued more than ten minutes ago, or — the case this check exists for — a
     finished callback URL from somebody else's sign-in, handed to this browser.
     Either way there is no verifier to prove the exchange with, and the code in
     the URL was issued for a request this browser did not make. */
  if (pending === undefined || code === null) return signInWith('rejected', config);

  try {
    const provider = await readIdentityProvider(config);
    if (provider === null) return signInWith('noProvider', config);

    const discovery = await discoveryFor(provider);
    const tokens = await exchangeCode(
      discovery,
      provider,
      config,
      { code, codeVerifier: pending.codeVerifier, ...(await secretOf(config)) },
      fetch,
    );
    const claims = await verifyIdToken(discovery, provider, { idToken: tokens.idToken, nonce: pending.nonce });

    const session = createSession({
      tokens,
      subject: String(claims.sub ?? ''),
      ...(typeof claims.auth_time === 'number' ? { authTime: claims.auth_time * 1_000 } : {}),
    });
    const headers = new Headers({ location: pending.next });
    headers.append('set-cookie', sessionCookie(session.id, config));
    // The binding has done its job; a second callback has nothing to present.
    headers.append('set-cookie', clearedPendingCookie(config));
    return new Response(null, { status: 303, headers });
  } catch (cause) {
    return signInWith(
      cause instanceof OidcError && cause.reason === 'unreachable' ? 'unreachable' : 'rejected',
      config,
    );
  }
}

/**
 * Back to the sign-in page, with the state it should draw.
 *
 * A relative `Location`, which RFC 9110 allows and every browser resolves: a
 * redirect built from `request.url` would carry whatever `Host` the caller sent,
 * and the one absolute URL this console uses is the registered redirect URI.
 */
/**
 * Back to the sign-in page, with the state it should draw, and without the
 * binding cookie.
 *
 * Cleared on every exit: whatever happened, the pending entry this browser held
 * is gone from the store, and a cookie that outlived it would be presented at the
 * next callback and match nothing.
 */
function signInWith(state: string, config: DashboardConfig): Response {
  return new Response(null, {
    status: 303,
    headers: { location: `/sign-in?state=${state}`, 'set-cookie': clearedPendingCookie(config) },
  });
}
