import { authorized, refusalAnswer } from '@/server/console-route';
import { readSessionTemplate } from '@/server/console-sessions';

/**
 * What a start may be built out of, re-read in the browser (ADR-010 §5.1).
 *
 * The sessions page reads this on the server so the form opens on the catalogue
 * the node is actually running against; this route is how it gets it **again**
 * without becoming a new page. What makes that necessary is that the catalogue
 * moves: an officer applies a narrower entity set or a boundary that permits one
 * output kind fewer, and a form drawn before that is a form offering a value the
 * node now answers 422 to. So the screen re-reads it after a refusal and after
 * anything it applied, beside the list.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const template = await readSessionTemplate(session.config, session.accessToken);
    if (template === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(template, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
