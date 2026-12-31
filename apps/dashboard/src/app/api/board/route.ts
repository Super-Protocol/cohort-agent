import { cookies } from 'next/headers';

import { loadDashboardConfig } from '@/server/config';
import { type BoardRead, readBoard } from '@/server/node-source';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { streamOf } from '@/server/sse';

/**
 * The audit board, as a stream of states (SUP-1249).
 *
 * Kept beside `/api/product` for the screen at `/audit`: the board the stage-4
 * recording was filmed from reads the same node through the same stream, and the
 * e2e specs that prove it follows the nodes still run against it.
 *
 * Every event is a board, `{"unavailable":"unreachable"}` or, on a deployment
 * with an identity provider, `{"unavailable":"signed-out"}`. There is no fourth
 * kind: when the node cannot be read the stream says so, and the screen renders
 * the absence rather than the last thing it saw.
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
      return await readBoard(config, fetch, context.accessToken);
    },
    unreachable,
  );
}
