import { loadDashboardConfig } from '@/server/config';
import { readProduct } from '@/server/product-source';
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
 * Every event is either a product state or `{"unavailable":"unreachable"}`.
 * There is no third kind: when the node cannot be read the stream says so, and
 * the screen renders the absence rather than the last thing it saw.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  return streamOf(request, config, (fetcher) => readProduct(config, fetcher), { unavailable: 'unreachable' });
}
