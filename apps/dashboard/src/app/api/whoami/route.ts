import { cookies } from 'next/headers';

import { loadDashboardConfig } from '@/server/config';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';

/**
 * Who is signed in, as the **node** read the token (ADR-010 §1.2).
 *
 * A relay and not an answer of its own: the dashboard holds the token, so it
 * could compose this document itself, and it must not. The role the console
 * renders by has to be the role the enforcement point resolved from the claim the
 * signed pack points at — otherwise the convenience and the control disagree, and
 * the screen draws a button the node answers 403 to.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  if (context.provider === null) {
    return Response.json({ status: 'no-identity-provider' }, { status: 404 });
  }
  if (context.accessToken === undefined) {
    return Response.json({ status: 'unauthorized', reason: 'no-session' }, { status: 401 });
  }

  const who = await readWhoAmI(config, context.accessToken);
  if (who === null) return Response.json({ status: 'unauthorized', reason: 'rejected' }, { status: 401 });
  return Response.json(who, { headers: { 'cache-control': 'no-store' } });
}
