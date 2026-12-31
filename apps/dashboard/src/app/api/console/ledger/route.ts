import { authorized, refusalAnswer } from '@/server/console-route';
import { readLedger } from '@/server/console-settings';

/**
 * The organization's signed chain, for the one fact the settings document does
 * not carry: which key signs now, and which ones it succeeded (ADR-010 §5.5).
 *
 * Read again in the browser after a rotation, because a rotation moves the key
 * the next document will be signed with and the screen that still named the old
 * `kid` would be naming a key that signs nothing. The answer of the rotation
 * carries both ids; this is what puts the succession's own date beside them.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const ledger = await readLedger(session.config, session.accessToken);
    if (ledger === null) return Response.json({ status: 'unavailable', reason: 'unreachable' }, { status: 503 });
    return Response.json(ledger, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
