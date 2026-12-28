import { describe, expect, it } from 'vitest';

import type { BoardState } from '@/lib/session';
import { BOARD_RETRY_DELAYS_MS, type BoardRead, type BoardStreamConnection, subscribeToBoard } from './stream';

/**
 * That the board's subscription is one the screen can leave.
 *
 * The defect these cover is a page that read "Node unreachable" for two minutes
 * while its node was serving behind it (SUP-1294): the node's Pod was
 * republished, its hostname refused the stream with a status rather than
 * dropping the connection, and `EventSource` closed for good instead of
 * reconnecting. A reload drew the whole board. So what is checked here is that
 * every failure is retried by us — and that nothing is remembered across one.
 */
describe('subscribing to the board stream', () => {
  /** The smallest connection that satisfies the subscription, under the test's control. */
  class FakeConnection implements BoardStreamConnection {
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    closed = false;

    send(payload: unknown): void {
      this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent<string>);
    }

    /** What the browser reports for both a dropped connection and a refused one. */
    fail(): void {
      this.onerror?.({} as Event);
    }

    close(): void {
      this.closed = true;
    }
  }

  /** A `subscribeToBoard` with its connections and its clock in the test's hands. */
  function harness(retryDelaysMs?: readonly number[]) {
    const connections: FakeConnection[] = [];
    const reads: BoardRead[] = [];
    const pending: { run: () => void; delayMs: number }[] = [];

    const stop = subscribeToBoard({
      source: '/api/board',
      retryDelaysMs,
      open: () => {
        const connection = new FakeConnection();
        connections.push(connection);
        return connection;
      },
      onRead: (read) => reads.push(read),
      schedule: (run, delayMs) => {
        const entry = { run, delayMs };
        pending.push(entry);
        return () => {
          const at = pending.indexOf(entry);
          if (at >= 0) pending.splice(at, 1);
        };
      },
    });

    /** Fires the retry that is due, as a timer would. */
    const elapse = (): number => {
      const entry = pending.shift();
      if (entry === undefined) throw new Error('no retry was scheduled');
      entry.run();
      return entry.delayMs;
    };

    const latest = (): FakeConnection => {
      const connection = connections.at(-1);
      if (connection === undefined) throw new Error('nothing was opened');
      return connection;
    };

    return { connections, reads, pending, stop, elapse, latest };
  }

  const board = { act: 'question' } as unknown as BoardState;
  const otherBoard = { act: 'result' } as unknown as BoardState;

  it('renders what the stream sends', () => {
    const { reads, latest, stop } = harness();

    latest().send({ board });

    expect(reads).toEqual([{ board }]);
    stop();
  });

  it('renders the absence when the stream fails', () => {
    const { reads, latest, stop } = harness();

    latest().send({ board });
    latest().fail();

    expect(reads).toEqual([{ board }, { unavailable: 'unreachable' }]);
    stop();
  });

  it('reopens the stream after a failure and draws the board the node sends', () => {
    const { connections, reads, latest, elapse, stop } = harness();

    latest().fail();
    expect(connections).toHaveLength(1);
    expect(connections[0]?.closed).toBe(true);

    elapse();
    expect(connections).toHaveLength(2);

    latest().send({ board });
    expect(reads).toEqual([{ unavailable: 'unreachable' }, { board }]);
    stop();
  });

  it('keeps reopening while the node refuses, and stays on the last delay', () => {
    const { connections, elapse, latest, stop } = harness();

    // Ten outages in a row: the board is still trying, and still trying soon.
    const delays: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      latest().fail();
      delays.push(elapse());
    }

    expect(connections).toHaveLength(11);
    expect(delays.slice(0, BOARD_RETRY_DELAYS_MS.length)).toEqual([...BOARD_RETRY_DELAYS_MS]);
    expect(delays.slice(BOARD_RETRY_DELAYS_MS.length)).toEqual(
      delays.slice(BOARD_RETRY_DELAYS_MS.length).map(() => BOARD_RETRY_DELAYS_MS.at(-1)),
    );
    stop();
  });

  it('starts the delays over once a connection has delivered a state', () => {
    const { latest, elapse, stop } = harness([5, 50]);

    latest().fail();
    expect(elapse()).toBe(5);
    latest().fail();
    expect(elapse()).toBe(50);

    // The node answered: the next outage is a first outage again.
    latest().send({ board });
    latest().fail();
    expect(elapse()).toBe(5);
    stop();
  });

  it('schedules one retry however many times the browser reports the same failure', () => {
    const { pending, connections, latest, stop } = harness();

    const connection = latest();
    connection.fail();
    connection.fail();
    connection.fail();

    expect(pending).toHaveLength(1);
    expect(connections).toHaveLength(1);
    stop();
  });

  it('remembers no board across a failure', () => {
    const { reads, latest, elapse, stop } = harness();

    latest().send({ board });
    latest().fail();
    elapse();

    // A reopened stream draws nothing until the node sends a state, and then
    // draws that one rather than the one before the outage.
    expect(reads.at(-1)).toEqual({ unavailable: 'unreachable' });
    latest().send({ board: otherBoard });
    expect(reads.at(-1)).toEqual({ board: otherBoard });
    stop();
  });

  it('renders the absence when an event is not a board, and keeps the stream', () => {
    const { reads, pending, latest, stop } = harness();

    latest().onmessage?.({ data: 'not json' } as MessageEvent<string>);

    expect(reads).toEqual([{ unavailable: 'unreachable' }]);
    expect(pending).toHaveLength(0);
    stop();
  });

  it('closes the connection and cancels the retry when the screen goes away', () => {
    const { connections, pending, latest, stop } = harness();

    latest().fail();
    expect(pending).toHaveLength(1);

    stop();

    expect(pending).toHaveLength(0);
    expect(connections).toHaveLength(1);
  });

  it('opens nothing more after it was stopped', () => {
    const { connections, latest, stop } = harness();

    const connection = latest();
    stop();
    expect(connection.closed).toBe(true);

    connection.fail();
    expect(connections).toHaveLength(1);
  });
});
