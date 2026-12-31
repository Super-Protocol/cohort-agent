import type { DashboardConfig } from './config';

/**
 * A node read, served as server-sent events.
 *
 * Shared by `/api/board` and `/api/product`, because the delivery is the same
 * and the recording depends on three properties of it:
 *
 * - **One connection for the whole session.** The browser holds one stream for
 *   ninety seconds instead of opening one per second.
 * - **An event only when the state changed.** A stalled session produces a quiet
 *   stream and the screen stalls with it, which is what makes a screen that moves
 *   evidence that a node moved.
 * - **Every event newer than the one before it.** A screen that steps backwards
 *   an act is a screen nobody can read a node off (SUP-1398, below).
 *
 * A read that throws is a node that did not answer, as far as the screen is
 * concerned: the stream sends `unreachable` and keeps reading, so the screen
 * leaves that state as soon as the node is back (SUP-1294).
 *
 * The read takes nothing, because what it needs differs per tick: a stream is
 * open for the length of a session and the access token it forwards is refreshed
 * underneath it (ADR-010 §1.5), so each tick resolves its own
 * (`src/server/session.ts`).
 */
export function streamOf<T>(
  request: Request,
  config: DashboardConfig,
  read: () => Promise<T>,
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

      /* One read of the node at a time, whatever the interval says.
       *
       * `tick` is async and `setInterval` does not wait for it, so without this
       * a read that outlasts the poll interval overlaps the next one, and the
       * screen draws whichever *finished* last. The slower read is the older
       * one, so the screen goes backwards: a 250ms trace of the recording stand
       * recorded `laboratories → exchange → laboratories → answer`, and at 25ms
       * the same arc flapped across the act boundary repeatedly, with the rail
       * showing a PSI run the perimeter did not (SUP-1398). `payload ===
       * previous` catches none of it — a stale state is a different state.
       *
       * A tick that lands while a read is out is dropped rather than queued:
       * queueing would only serve the same staleness one interval later, and the
       * next tick reads the node again anyway. So the screen is as live as the
       * slowest read rather than as the interval, which is the honest claim.
       * Reading all of a node's documents on one tick is what keeps them
       * consistent (`/api/product`), and that only holds if the ticks themselves
       * arrive in the order they were read.
       */
      let reading = false;

      const tick = async (): Promise<void> => {
        if (reading) return;
        reading = true;
        try {
          send(await read());
        } catch {
          // The failure itself is the server's business; the screen is told only
          // that the node did not answer.
          send(unreachable);
        } finally {
          reading = false;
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
