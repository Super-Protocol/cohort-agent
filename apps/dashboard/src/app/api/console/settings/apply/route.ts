import { authorized, refusalAnswer } from '@/server/console-route';
import { applySettings } from '@/server/console-settings';
import { refusedAnswer } from '@/server/console-write';

/**
 * One section of the settings, applied (ADR-010 §5.2–5.4).
 *
 * 200 and not 202, because by the time the node answers the settings **are** the
 * new ones: the generation is on the state volume, the receipt is in the
 * published ledger and the next model call reads the new document. This route
 * adds nothing to that — it forwards the body and the session's access token and
 * relays the answer, which is the point: the token is what the node records a
 * hash of in the receipt (§2.5), and a console that minted its own authority here
 * would be the one place in the chain of custody with nobody in it.
 *
 * It does not check which role the section needs, the freshness of the
 * authentication or the base generation. All three are the node's — the route is
 * reachable by an operator because two of the five sections are an operator's,
 * and `SettingsApplyService` refuses the rest with the role they need — and a
 * copy of any of them here would be a second enforcement point that can drift
 * from the first.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await applySettings(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
