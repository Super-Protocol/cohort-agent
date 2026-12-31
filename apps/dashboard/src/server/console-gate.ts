import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { loadDashboardConfig } from './config';
import { PATHNAME_HEADER } from './request-path';
import { SESSION_COOKIE, sessionContext } from './session';

/**
 * The door, in one place, in front of every page of the board hostname
 * (ADR-010 §1.5).
 *
 * In the **root layout** and not in the middleware, because the decision needs
 * two things the edge runtime does not have: the node's signed pack, which is
 * what says whether this deployment has a provider at all, and the server-side
 * session store, which is where the tokens are. In the layout it is made once per
 * page render, for every page, including a page somebody adds next week without
 * reading this file.
 *
 * Three outcomes:
 *
 * - **No provider** — the pack names none. Nothing happens, and that is ADR-010's
 *   last consequence: such a deployment behaves exactly as it did before stage 2,
 *   which is what keeps the recording stand valid while the console is built.
 * - **A provider and a session** — the page renders. The access token it will
 *   forward is resolved per request, and refreshed here if it was about to expire.
 * - **A provider and no session** — the sign-in page, with `next` set so a
 *   bookmarked console page survives the door.
 *
 * The pages in front of the door are the door itself (`/sign-in`) and the way
 * through it (`/auth/*`, which are route handlers and have no layout anyway).
 *
 * It is not the enforcement point and never claims to be: the node verifies the
 * token again on every request it serves, and a browser that got past this with a
 * forged cookie would reach screens whose every document is a 401.
 */
export async function guardConsolePath(): Promise<void> {
  const pathname = (await headers()).get(PATHNAME_HEADER) ?? '/';
  if (pathname === '/sign-in' || pathname.startsWith('/auth/')) return;

  const config = loadDashboardConfig();
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  const context = await sessionContext(cookie, config);
  if (context.provider === null || context.accessToken !== undefined) return;

  const next = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname)}`;
  redirect(`/sign-in${next}`);
}
