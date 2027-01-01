import { authorized, refusalAnswer } from '@/server/console-route';
import { stopSession } from '@/server/console-sessions';
import { refusedAnswer } from '@/server/console-write';

/**
 * Stop a session: close what it agreed and record that an operator ended it
 * (ADR-010 §5.1, §4.2).
 *
 * 200, because by the time the node answers the agreements are gone — a message
 * that arrives on one afterwards meets the path that already exists for "no
 * agreement matching the message" and the peer re-handshakes. There is no
 * counterpart that reopens one: a re-run is a new session with parameters of its
 * own.
 *
 * The id travels in the path and nothing else travels at all. Which session this
 * is is the only thing a stop needs, the node decides whether it may be stopped,
 * and a body would be a place for a second answer to a question the path already
 * asked.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(_request: Request, context: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  const { sessionId } = await context.params;
  try {
    const written = await stopSession(session.config, session.accessToken, sessionId);
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
