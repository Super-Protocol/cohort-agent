import { cookies } from 'next/headers';

import { loadDashboardConfig } from '@/server/config';
import { logoutUrl, readIdentityProvider } from '@/server/oidc';
import { clearedSessionCookie, discoveryFor, endSession, SESSION_COOKIE } from '@/server/session';

/**
 * Sign out, here and at the provider (ADR-010 §1.5).
 *
 * Both, in that order. The server-side session is dropped first, so the tokens
 * are gone whatever the provider does next; the browser is then sent to the
 * provider's RP-initiated logout, so the next sign-in is a sign-in and not a
 * silent re-issue of the session that was just ended. A provider that publishes
 * no `end_session_endpoint` gets the first half and the sign-in page says the
 * browser no longer holds a session — which is the truth, stated no wider than it
 * holds.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return await signOut();
}

/** The console's own control is a form POST, so the sign-out is not a link a prefetch can follow. */
export async function POST(): Promise<Response> {
  return await signOut();
}

async function signOut(): Promise<Response> {
  const config = loadDashboardConfig();
  const session = endSession((await cookies()).get(SESSION_COOKIE)?.value);
  const signedOut = `${config.publicUrl ?? ''}/sign-in?state=signedOut`;

  let location = '/sign-in?state=signedOut';
  try {
    const provider = await readIdentityProvider(config);
    if (provider !== null && config.publicUrl !== undefined) {
      const atProvider = logoutUrl(await discoveryFor(provider), provider, {
        ...(session === undefined ? {} : { idToken: session.tokens.idToken }),
        returnTo: signedOut,
      });
      if (atProvider !== null) location = atProvider;
    }
  } catch {
    // A provider that cannot be reached cannot end its own session. This browser's
    // is ended regardless, which is the half this deployment owns.
  }

  return new Response(null, {
    status: 303,
    headers: { location, 'set-cookie': clearedSessionCookie(config) },
  });
}
