import { authorized, refusalAnswer } from '@/server/console-route';
import { rotateKey } from '@/server/console-settings';
import { refusedAnswer } from '@/server/console-write';

/**
 * Retire this organization's signing key for a new one (ADR-010 §5.5).
 *
 * Nothing is re-signed and nothing stops verifying: the retired public half stays
 * in `identity.json` and in the sealed state, and `verify` resolves a signer by
 * `kid` across current and retired keys. What the succession needs is to be *in*
 * the chain, which is why it takes a generation of its own and carries both keys'
 * signatures — the new one proving possession, the old one proving that whoever
 * held it authorized being succeeded.
 *
 * An officer's write with the step-up on it, and both are the node's
 * (`@RequiresRole('officer', { fresh: true })`). This route forwards the reason
 * and the session's access token and relays the answer.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await rotateKey(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
