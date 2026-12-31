import { previewBoundary } from '@/server/console-boundary';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * What the set this sentence compiles to would be, with nothing applied
 * (ADR-010 appendix, SUP-1377 decision 3).
 *
 * The officer's own review, answered by the same compiler and the same hash the
 * apply uses — which is the whole reason the preview is honest and the reason it
 * is a node call rather than something this container works out: a browser that
 * compiled its own Cedar would be showing a reader a set nothing is going to
 * sign, and a browser that computed its own hash would be putting a number on
 * screen no peer will ever see.
 *
 * The body is relayed verbatim. The node parses it, the node refuses it, and the
 * node names the field — a second parse here would answer 400 to a body the
 * enforcement point would have answered 422 to, with a different field in it.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await previewBoundary(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
