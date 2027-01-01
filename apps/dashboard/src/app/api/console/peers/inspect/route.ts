import { inspectPeer } from '@/server/console-peers';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * What a host says it is, with nothing applied (ADR-010 §4.4).
 *
 * The node opens a pinned channel to the hostname in the body, fetches that
 * host's evidence and its identity document over it and reports what it verified.
 * This route forwards the body and the session's access token and relays the
 * answer, which is the point: the read is an **officer's** — it is a primitive for
 * asking this enclave to connect out to a named host — and a console that minted
 * its own authority here would be the one place in that chain with nobody in it.
 *
 * It checks neither the role nor the hostname. Both are the node's
 * (`@RequiresRole('officer')` on the route, `hostnameSchema` on the body), and a
 * copy of either here would be a second enforcement point that can drift from the
 * first.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const inspected = await inspectPeer(session.config, session.accessToken, await request.json());
    if ('refused' in inspected) return refusedAnswer(inspected.refused);
    return Response.json(inspected.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
