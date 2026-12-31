import { cookies } from 'next/headers';

import type { ProductRead } from '@/lib/product/stream';
import { loadDashboardConfig } from '@/server/config';
import { readProduct } from '@/server/product-source';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { streamOf } from '@/server/sse';

/**
 * The product surface, as a stream of states.
 *
 * One connection for the whole session rather than a poll per screen: the node
 * addresses stay on the server where the chart put them, and the browser holds
 * one stream for the Session Room, the console and the receipts view together.
 * Reading all five documents on one tick is also what keeps them consistent —
 * a rail a second ahead of the perimeter it belongs to would be two answers to
 * one question.
 *
 * Every event is a product state, `{"unavailable":"unreachable"}` or, on a
 * deployment with an identity provider, `{"unavailable":"signed-out"}`.
 *
 * The session is resolved **per tick** and not once at connect time. A stream is
 * open for minutes and an access token lives five (ADR-010 §1.5): the refresh
 * happens on the server, under an open stream, and the moment it can no longer
 * happen the screen is told to go back to the door rather than quietly showing a
 * board nobody is authorized for.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;

  return streamOf(
    request,
    config,
    async () => {
      const context = await sessionContext(cookie, config);
      if (context.provider !== null && context.accessToken === undefined) {
        return { unavailable: 'signed-out' } satisfies ProductRead;
      }
      return await readProduct(config, fetch, context.accessToken);
    },
    { unavailable: 'unreachable' },
  );
}
