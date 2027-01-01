import { applyBoundary } from '@/server/console-boundary';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * The officer's authorized change, applied (ADR-010 §2.2).
 *
 * 200 and not 202, because by the time the node answers the boundary **is** the
 * new one: the generation is on the state volume, the receipt is in the ledger
 * and this node’s engine evaluates the new set — the peer compares meaning
 * hashes at its next handshake and never loads this set (ADR-003 §4). This route
 * adds nothing to that: it forwards the body and the session's access token and
 * relays the answer, which is the point — the token is what the node records a
 * hash of in the receipt (§2.5), and a console that minted its own authority
 * here would be the one place in the chain of custody with nobody in it.
 *
 * It does not check the role, the freshness of the authentication or the base
 * hash. All three are the node's (`@RequiresRole('officer', { fresh: true })`
 * and the compare-and-swap), and a copy of any of them here would be a second
 * enforcement point that can drift from the first.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await applyBoundary(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
