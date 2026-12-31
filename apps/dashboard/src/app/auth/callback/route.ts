import { loadDashboardConfig } from '@/server/config';
import { exchangeCode, OidcError, readIdentityProvider, verifyIdToken } from '@/server/oidc';
import { createSession, discoveryFor, secretOf, sessionCookie, takePendingSignIn } from '@/server/session';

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

  // The provider refused before any code was issued — a cancelled login, a
  // consent that was not given. Not an error of this deployment's.
  if (parameters.get('error') !== null) return signInWith('signedOut');

  const pending = takePendingSignIn(parameters.get('state'));
  const code = parameters.get('code');
  // No pending request for this `state`: a callback this browser did not start,
  // or one it started more than ten minutes ago. Either way there is no verifier
  // to prove the exchange with.
  if (pending === undefined || code === null) return signInWith('rejected');

  try {
    const provider = await readIdentityProvider(config);
    if (provider === null) return signInWith('noProvider');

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
    return new Response(null, {
      status: 303,
      headers: { location: pending.next, 'set-cookie': sessionCookie(session.id, config) },
    });
  } catch (cause) {
    return signInWith(cause instanceof OidcError && cause.reason === 'unreachable' ? 'unreachable' : 'rejected');
  }
}

/**
 * Back to the sign-in page, with the state it should draw.
 *
 * A relative `Location`, which RFC 9110 allows and every browser resolves: a
 * redirect built from `request.url` would carry whatever `Host` the caller sent,
 * and the one absolute URL this console uses is the registered redirect URI.
 */
function signInWith(state: string): Response {
  return new Response(null, { status: 303, headers: { location: `/sign-in?state=${state}` } });
}
