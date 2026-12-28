import type { BoardState } from '@/lib/session';

/**
 * One state of the stream: a board, or the reason there is none.
 *
 * `unavailable` is a real answer and the one the design depends on: the node did
 * not answer, or answered something that is not a session, so the board renders
 * the absence instead of the last state it had. Nothing is cached between
 * reads — a dashboard that kept a copy would keep showing a node that went away,
 * which is the one thing a screen making verifiable claims must not do.
 */
export type BoardRead = { board: BoardState } | { unavailable: 'unreachable' };

/**
 * The part of `EventSource` this subscription uses.
 *
 * Three members, so the reconnect is a plain-Node unit test against a connection
 * the test drives rather than something only a browser can exercise.
 */
export interface BoardStreamConnection {
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export interface BoardSubscriptionOptions {
  /** The stream to subscribe to. */
  source: string;
  /** Opens one connection. `new EventSource(url)` in the browser. */
  open: (source: string) => BoardStreamConnection;
  /** Called with every state the screen should render. */
  onRead: (read: BoardRead) => void;
  /** Defers the next attempt and returns its cancel. `setTimeout` in the browser. */
  schedule?: (attempt: () => void, delayMs: number) => () => void;
  /** Waits before the first, second, … retry. The last entry repeats forever. */
  retryDelaysMs?: readonly number[];
}

/**
 * How long the board waits before trying the node again.
 *
 * Short, and it stays short. The case this exists for is a node restarting while
 * the board is on camera, so five seconds is the ceiling rather than a step on
 * the way to a minute: the screen has to be back before anyone watching decides
 * it is broken.
 */
export const BOARD_RETRY_DELAYS_MS = [1_000, 1_000, 2_000, 5_000] as const;

/**
 * Subscribes to the board stream and keeps the subscription alive.
 *
 * `EventSource` reconnects a *dropped* connection on its own, but not one the
 * server refused: a non-200 status or a content type that is not
 * `text/event-stream` makes the browser fail the connection for good instead of
 * reestablishing it. The dashboard is a container of the node's own Pod, so while
 * that Pod is being republished the hostname answers exactly that — and a board
 * opened across its node's restart stayed on "Node unreachable" for the whole arc
 * while `GET /api/board` on the same hostname served a full board (SUP-1294).
 *
 * So the retry is ours, for every error and not just the recoverable half: the
 * connection is closed and a new one opened on a short schedule, indefinitely.
 * "Node unreachable" is a state the screen leaves as soon as the node answers,
 * the way a reload would, and no path through here ends in it while the node is
 * serving.
 *
 * What does not change: nothing is remembered across a drop. Every error renders
 * the absence first, and only an event from the node puts a board back.
 *
 * @returns the unsubscribe: cancels any pending retry and closes the connection.
 */
export function subscribeToBoard({
  source,
  open,
  onRead,
  schedule = afterTimeout,
  retryDelaysMs = BOARD_RETRY_DELAYS_MS,
}: BoardSubscriptionOptions): () => void {
  let connection: BoardStreamConnection | null = null;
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
        onRead(JSON.parse(event.data) as BoardRead);
      } catch {
        onRead({ unavailable: 'unreachable' });
      }
    };

    events.onerror = () => {
      if (stopped || settled) return;
      settled = true;
      onRead({ unavailable: 'unreachable' });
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
