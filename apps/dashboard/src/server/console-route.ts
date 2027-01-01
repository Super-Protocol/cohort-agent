import { cookies } from 'next/headers';

import { type DashboardConfig, loadDashboardConfig } from './config';
import { isNodeRefused, type NodeRefused } from './node-source';
import { SESSION_COOKIE, sessionContext } from './session';

/**
 * The three answers every console route on this path shares, before it reaches
 * the node (ADR-010 §1.5).
 *
 * A route answers a `fetch` with a **status** and not a page: the gate in the
 * root layout sends a browser to the sign-in page, and a route that redirected
 * instead would hand a `fetch` a login page as JSON. So the same three outcomes
 * are statuses here — no provider at all, no session, and the node's own refusal
 * of a token — and the client decides which screen each is (`useWhoAmI` reads
 * the identical shapes).
 */

export type Authorized = { config: DashboardConfig; accessToken: string } | { answer: Response };

export async function authorized(): Promise<Authorized> {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  if (context.provider === null) {
    return { answer: Response.json({ status: 'no-identity-provider' }, { status: 404 }) };
  }
  if (context.accessToken === undefined) {
    return { answer: Response.json({ status: 'unauthorized', reason: 'no-session' }, { status: 401 }) };
  }
  return { config, accessToken: context.accessToken };
}

/**
 * The node's refusal of this person's token, relayed with its own reason.
 *
 * `no-role` is an account an officer grants a role to in the identity provider;
 * everything else at 401 or 403 is the deployment's issuer settings and the
 * provider disagreeing. Two different screens, so two different answers — the
 * same split `/api/whoami` keeps.
 */
export function refusalAnswer(cause: unknown): Response | undefined {
  if (!isNodeRefused(cause)) return undefined;
  return Response.json({ status: 'forbidden', reason: cause.refusal }, { status: statusOf(cause.refusal) });
}

/**
 * The code each refusal is relayed under, which is the node's own code.
 *
 * 403 for an account with no role, 503 for a provider whose own deployment is not
 * the approved version — that one is about nobody's token, so a 401 would have
 * told the person their credentials were the problem — and 401 for the rest.
 */
export function statusOf(refusal: NodeRefused['refusal']): number {
  if (refusal === 'no-role') return 403;
  if (refusal === 'provider-unattested') return 503;
  return 401;
}
