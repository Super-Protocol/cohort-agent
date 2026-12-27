import { loadDashboardConfig } from '@/server/config';
import { type BoardRead, readBoard } from '@/server/node-source';

/**
 * The board, as a stream of states.
 *
 * Server-sent events rather than a polled endpoint in the browser, for two
 * reasons the recording depends on: the node addresses stay on the server, where
 * the chart put them, and the browser holds one connection for the whole session
 * instead of opening one per second for ninety seconds. The server reads the
 * nodes on an interval and sends what it read; it sends an event only when the
 * state changed, so a stalled session produces a quiet stream and the board
 * stalls with it.
 *
 * Every event is either a board or `{"unavailable":"unreachable"}`. There is no
 * third kind: when the node cannot be read the stream says so, and the screen
 * renders the absence rather than the last thing it saw.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const config = loadDashboardConfig();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let previous = '';
      let open = true;

      const send = (read: BoardRead): void => {
        const payload = JSON.stringify(read);
        if (payload === previous) return;
        previous = payload;
        try {
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        } catch {
          // The client went away between the read and the write. Nothing to
          // recover: the next tick finds the stream closed and stops it.
          stop();
        }
      };

      // Declared before `send` uses it; assigned below, once the timer exists.
      let stop = (): void => {
        open = false;
      };

      const tick = async (): Promise<void> => {
        try {
          send(await readBoard(config));
        } catch {
          // A read that threw is a node that did not answer, as far as the screen
          // is concerned. The failure itself is the server's business.
          send({ unavailable: 'unreachable' });
        }
      };

      await tick();
      const timer = setInterval(() => {
        if (open) void tick();
      }, config.pollIntervalMs);

      stop = (): void => {
        if (!open) return;
        open = false;
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          // Already closed by the client going away.
        }
      };

      request.signal.addEventListener('abort', stop);
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
    },
  });
}
