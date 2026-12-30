/**
 * One subscription to a server-sent stream, kept alive.
 *
 * Both live surfaces use it — the audit board (`lib/board/stream.ts`) and the
 * product surface (`lib/product/stream.ts`) — because the behaviour they need is
 * the same and it is not the browser's: `EventSource` reconnects a *dropped*
 * connection on its own, but not one the server refused. A non-200 status or a
 * content type that is not `text/event-stream` makes the browser fail the
 * connection for good instead of reestablishing it.
 *
 * The dashboard is a container of the node's own Pod, so while that Pod is being
 * republished the hostname answers exactly that — and a screen opened across its
 * node's restart stayed on "Node unreachable" for the whole arc while the same
 * hostname served a full board (SUP-1294).
 *
 * So the retry is ours, for every error and not just the recoverable half: the
 * connection is closed and a new one opened on a short schedule, indefinitely.
 * "Node unreachable" is a state the screen leaves as soon as the node answers,
 * the way a reload would.
 *
 * What does not change: nothing is remembered across a drop. Every error renders
 * the absence first, and only an event from the node puts a state back.
 */

/**
 * The part of `EventSource` a subscription uses.
 *
 * Three members, so the reconnect is a plain-Node unit test against a connection
 * the test drives rather than something only a browser can exercise.
 */
export interface StreamConnection {
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export interface StreamSubscriptionOptions<T> {
  /** The stream to subscribe to. */
  source: string;
  /** Opens one connection. `new EventSource(url)` in the browser. */
  open: (source: string) => StreamConnection;
  /** Called with every state the screen should render. */
  onRead: (read: T) => void;
  /** What the screen renders when the node did not answer, or answered rubbish. */
  unreachable: T;
  /** Defers the next attempt and returns its cancel. `setTimeout` in the browser. */
  schedule?: (attempt: () => void, delayMs: number) => () => void;
  /** Waits before the first, second, … retry. The last entry repeats forever. */
  retryDelaysMs?: readonly number[];
}

/**
 * How long a screen waits before trying the node again.
 *
 * Short, and it stays short. The case this exists for is a node restarting while
 * the screen is on camera, so five seconds is the ceiling rather than a step on
 * the way to a minute: the screen has to be back before anyone watching decides
 * it is broken.
 */
export const STREAM_RETRY_DELAYS_MS = [1_000, 1_000, 2_000, 5_000] as const;

/**
 * Subscribes to a stream and keeps the subscription alive.
 *
 * @returns the unsubscribe: cancels any pending retry and closes the connection.
 */
export function subscribeToStream<T>({
  source,
  open,
  onRead,
  unreachable,
  schedule = afterTimeout,
  retryDelaysMs = STREAM_RETRY_DELAYS_MS,
}: StreamSubscriptionOptions<T>): () => void {
  let connection: StreamConnection | null = null;
  let cancelRetry: (() => void) | null = null;
  let failures = 0;
  let stopped = false;

  const connect = (): void => {
    if (stopped) return;
    cancelRetry = null;
    const events = open(source);
    connection = events;
    // One connection schedules at most one retry, however many times the browser
    // reports the same failure.
    let settled = false;

    events.onmessage = (event: MessageEvent<string>) => {
      if (stopped) return;
      // A connection that delivered a state is a working connection: the next
      // outage starts from the first delay again rather than from wherever the
      // previous one left off.
      failures = 0;
      try {
        onRead(JSON.parse(event.data) as T);
      } catch {
        onRead(unreachable);
      }
    };

    events.onerror = () => {
      if (stopped || settled) return;
      settled = true;
      onRead(unreachable);
      events.close();
      if (connection === events) connection = null;
      const delayMs = retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)] ?? 0;
      failures += 1;
      cancelRetry = schedule(connect, delayMs);
    };
  };

  connect();

  return () => {
    stopped = true;
    cancelRetry?.();
    cancelRetry = null;
    connection?.close();
    connection = null;
  };
}

function afterTimeout(attempt: () => void, delayMs: number): () => void {
  const timer = setTimeout(attempt, delayMs);
  return () => clearTimeout(timer);
}
