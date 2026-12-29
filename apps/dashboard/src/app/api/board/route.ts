import { loadDashboardConfig } from '@/server/config';
import { type BoardRead, readBoard } from '@/server/node-source';
import { streamOf } from '@/server/sse';

/**
 * The audit board, as a stream of states (SUP-1249).
 *
 * Kept beside `/api/product` for the screen at `/audit`: the board the stage-4
 * recording was filmed from reads the same node through the same stream, and the
 * e2e specs that prove it follows the nodes still run against it.
 *
 * Every event is either a board or `{"unavailable":"unreachable"}`. There is no
 * third kind: when the node cannot be read the stream says so, and the screen
 * renders the absence rather than the last thing it saw.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const unreachable: BoardRead = { unavailable: 'unreachable' };
  return streamOf(request, config, (fetcher) => readBoard(config, fetcher), unreachable);
}
