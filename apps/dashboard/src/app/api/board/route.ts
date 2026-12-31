import { cookies } from 'next/headers';

import { loadDashboardConfig } from '@/server/config';
import { type BoardRead, isNodeRefused, readBoard } from '@/server/node-source';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { streamOf } from '@/server/sse';

/**
 * The audit board, as a stream of states (SUP-1249).
 *
 * Kept beside `/api/product` for the screen at `/audit`: the board the stage-4
 * recording was filmed from reads the same node through the same stream, and the
 * e2e specs that prove it follows the nodes still run against it.
 *
 * Every event is a board or an `unavailable` with the reason there is none
 * (`@/lib/product/stream`). When the node cannot be read the stream says so, and
 * the screen renders the absence rather than the last thing it saw; when the node
 * **refuses** this session the stream says that instead, because a person with no
 * role needs a different sentence from a node that is down.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const unreachable: BoardRead = { unavailable: 'unreachable' };
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;

  return streamOf(
    request,
    config,
    async () => {
      const context = await sessionContext(cookie, config);
      if (context.provider !== null && context.accessToken === undefined) {
        return { unavailable: 'signed-out' } satisfies BoardRead;
      }
      try {
        return await readBoard(config, fetch, context.accessToken);
      } catch (cause) {
        // The node refused this session rather than failing to answer. Carried
        // through, because "you have no role here" and "the node is down" are
        // different sentences and only one of them is about the person.
        if (isNodeRefused(cause)) return { unavailable: cause.refusal } satisfies BoardRead;
        throw cause;
      }
    },
    unreachable,
  );
}
