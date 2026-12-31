import { readConsoleBoundary } from '@/server/console-boundary';
import { authorized, refusalAnswer } from '@/server/console-route';

/**
 * The boundary this node is running, re-read in the browser (ADR-010 §2).
 *
 * The page renders this document on the server; this route is how the screen
 * gets it **again** without becoming a new page. Three moments need that and each
 * one is a correctness requirement rather than a convenience:
 *
 * - a 409 `stale-boundary`, where the base the screen was drawn against is not
 *   the one in force and the officer has to be shown the sentence that is;
 * - the generation that comes back from an apply, so the screen the receipt is
 *   on is the screen of the set now running;
 * - an apply whose answer was lost, where the node may have applied it anyway and
 *   the only honest next step is to read what is in force.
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
    const boundary = await readConsoleBoundary(session.config, session.accessToken);
    // 503 and not an empty document: "this node has no signed set yet" is a
    // different claim from "its boundary has no rules", and the screen it draws
    // for each is a different screen.
    if (boundary === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(boundary, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
