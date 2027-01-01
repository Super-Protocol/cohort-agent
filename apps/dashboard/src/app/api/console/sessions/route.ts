import { authorized, refusalAnswer } from '@/server/console-route';
import { readSessionList, startSession } from '@/server/console-sessions';
import { refusedAnswer } from '@/server/console-write';

/**
 * The sessions this node holds, and the start that adds one (ADR-010 §5.1).
 *
 * Both halves on one route because both are one path on the node, and the screen
 * uses them in one breath: a start answers with the id it minted, and the row for
 * it appears on the next read. The list is re-read in the browser rather than
 * only on the server render for three reasons, and each of them is a session
 * changing under a screen that is already open — a start this person made, a stop
 * they made, and a session a *peer* opened by naming its id in a hello, which
 * this node files its own half of without anybody here asking for it.
 *
 * A relay and nothing else: the documents are the node's, parsed against the
 * published schemas on the way through, and the token is this container's session
 * — the browser holds none. The role is the node's too; this route is reachable
 * by anybody signed in and the node answers 403 to a viewer's start, which is the
 * refusal the screen draws (§1.4).
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const list = await readSessionList(session.config, session.accessToken);
    // 503 and not an empty list: "this node did not answer" is a different claim
    // from "it holds no sessions", and the screen for each is different.
    if (list === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(list, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await startSession(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    /* 202, as the node answered: the id exists and its document is signed, and
       the act it opened is still running. A 200 here would tell the screen the
       session had finished something. */
    return Response.json(written.document, { status: 202, headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
