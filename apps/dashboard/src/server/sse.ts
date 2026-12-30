import type { DashboardConfig } from './config';

/**
 * A node read, served as server-sent events.
 *
 * Shared by `/api/board` and `/api/product`, because the delivery is the same
 * and the recording depends on two properties of it:
 *
 * - **One connection for the whole session.** The browser holds one stream for
 *   ninety seconds instead of opening one per second.
 * - **An event only when the state changed.** A stalled session produces a quiet
 *   stream and the screen stalls with it, which is what makes a screen that moves
 *   evidence that a node moved.
 *
 * A read that throws is a node that did not answer, as far as the screen is
 * concerned: the stream sends `unreachable` and keeps reading, so the screen
 * leaves that state as soon as the node is back (SUP-1294).
 */
export function streamOf<T>(
  request: Request,
  config: DashboardConfig,
  read: (fetcher: typeof fetch) => Promise<T>,
  unreachable: T,
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let previous = '';
      let open = true;

      const send = (state: T): void => {
        const payload = JSON.stringify(state);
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
          send(await read(fetch));
        } catch {
          // The failure itself is the server's business; the screen is told only
          // that the node did not answer.
          send(unreachable);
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
