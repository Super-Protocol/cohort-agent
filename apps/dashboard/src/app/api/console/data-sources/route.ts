import { authorized, refusalAnswer } from '@/server/console-route';
import { readDataSources } from '@/server/console-settings';

/**
 * The datasets an operator may bind (ADR-010 §5.3).
 *
 * The one read on this surface that is above a role: it is the list behind a
 * control, the node answers it by asking the records server over MCP, and a
 * viewer has the bound dataset on the settings document already. A viewer who
 * reaches this route gets 403 relayed from the node, and the screen draws the
 * list's absence rather than treating it as a sign-in that stopped working.
 *
 * 503 covers both a node that did not answer and one that answered 404; a
 * deployment with no records server at all answers 200 with `available: false`,
 * which is a document and not a failure — the Pharma and laboratory deployments,
 * and a state the screen has words for.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const sources = await readDataSources(session.config, session.accessToken);
    if (sources === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(sources, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
