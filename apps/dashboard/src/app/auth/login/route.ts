import { loadDashboardConfig } from '@/server/config';
import { authorizationRequest, OidcError, readIdentityProvider } from '@/server/oidc';
import { discoveryFor, pendingCookie, rememberPendingSignIn } from '@/server/session';

/**
 * The way in: an authorization request with PKCE, built on the server
 * (ADR-010 §1.1).
 *
 * A redirect and not a page, because everything it needs is server-side — the
 * provider out of the node's signed pack, the discovery document, and the
 * `state`, `nonce` and code verifier it keeps for the callback. The browser gets
 * a `Location` and nothing to hold.
 *
 * `?prompt=login` is the officer step-up of ADR-010 §6: the node requires an
 * `auth_time` inside ten minutes before it signs anything, and only the provider's
 * own login moves it.
 *
 * `?next=` is where to land afterwards, and it is **a path on this origin or
 * nothing**: an open redirect on a sign-in route is how a provider's own
 * credibility gets borrowed to send somebody somewhere else.
 *
 * It also sets the one cookie that makes the callback safe — see
 * `PendingSignIn.browser` in `src/server/session.ts`.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const parameters = new URL(request.url).searchParams;

  let provider: Awaited<ReturnType<typeof readIdentityProvider>>;
  try {
    provider = await readIdentityProvider(config);
  } catch {
    return signInWith('unreachable');
  }
  if (provider === null) return signInWith('noProvider');

  try {
    const discovery = await discoveryFor(provider);
    const authorization = authorizationRequest(discovery, provider, config, {
      ...(parameters.get('prompt') === 'login' ? { prompt: 'login' as const } : {}),
    });
    /* The browser binding: `state` travels through the provider in a URL, so the
       callback has to prove it arrived in the user agent that started this
       request. The cookie is that proof and is `HttpOnly`, so the script that
       would read it cannot (RFC 6749 §10.12). */
    const browser = rememberPendingSignIn({
      state: authorization.state,
      nonce: authorization.nonce,
      codeVerifier: authorization.codeVerifier,
      next: pathWithin(parameters.get('next')),
    });
    return new Response(null, {
      status: 303,
      headers: { location: authorization.url, 'set-cookie': pendingCookie(browser, config) },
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

/**
 * A path on this origin, or `/`.
 *
 * `new URL(candidate, base)` normalises `..` rather than refusing it, so the
 * check is that the resolved origin is still this one — the same reasoning as the
 * dataset-id check in `apps/node`: it is the pattern that keeps a pointer inside
 * the root, not the path arithmetic.
 */
function pathWithin(candidate: string | null): string {
  if (candidate === null || !candidate.startsWith('/') || candidate.startsWith('//')) return '/';
  return candidate;
}
