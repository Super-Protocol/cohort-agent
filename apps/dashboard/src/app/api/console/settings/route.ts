import { authorized, refusalAnswer } from '@/server/console-route';
import { readConsoleSettings } from '@/server/console-settings';

/**
 * The settings this node is running, re-read in the browser (ADR-010 §5.2–5.4).
 *
 * Each of the three settings screens renders this document on the server; this
 * route is how it gets it **again** without becoming a new page. Three moments
 * need that, and each is a correctness requirement rather than a convenience:
 *
 * - a 409 `stale-generation`, where the counter the screen was drawn against has
 *   moved — by somebody else's settings change, a peers change or a *boundary*
 *   apply, which share one counter (§3.3) — and the person has to be shown what
 *   is in force before they apply anything;
 * - the generation that comes back from an apply, so the screen the receipt is on
 *   is the screen of the settings now running;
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
    const settings = await readConsoleSettings(session.config, session.accessToken);
    // 503 and not an empty document: "this node did not answer" is a different
    // claim from "its settings are empty", and the screen for each is different.
    if (settings === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
