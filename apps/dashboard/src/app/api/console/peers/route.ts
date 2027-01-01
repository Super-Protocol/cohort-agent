import { readConsolePeers } from '@/server/console-peers';
import { authorized, refusalAnswer } from '@/server/console-route';

/**
 * Who this organization has approved, re-read in the browser (ADR-010 §4.4).
 *
 * The peers screen renders this document on the server; this route is how it gets
 * it **again** without becoming a new page. Four moments need that, and each is a
 * correctness requirement rather than a convenience:
 *
 * - the generation that comes back from an apply, so the screen the receipt is on
 *   is the screen of the trust now in force;
 * - a 409 `stale-trust`, where the generation the screen was drawn against has
 *   moved and the person has to see what is applied before they apply anything;
 * - an apply whose answer was lost, where the node may have applied it anyway and
 *   reading what is in force is the only honest next step;
 * - `open` — what a revoke would close — which is counted by the very store the
 *   revoke empties, so a confirmation drawn from a stale read would promise a
 *   number the apply then disagrees with.
 *
 * A relay and nothing else: the document is the node's, parsed against the
 * published schema on the way through, and the token is this container's session
 * — the browser holds none.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const peers = await readConsolePeers(session.config, session.accessToken);
    // 503 and not an empty document: "this node did not answer" is a different
    // claim from "this organization has approved nobody", and the screen for each
    // is different.
    if (peers === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(peers, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
