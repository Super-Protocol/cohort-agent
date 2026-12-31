import { describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import { streamOf } from './sse';

/**
 * That the stream behind both live surfaces delivers states in the order it read
 * them — and keeps the two properties the recording already depended on.
 *
 * The defect these cover is a Session Room that stepped *backwards* an act
 * (SUP-1398): `tick` is async, `setInterval` did not wait for it, and a read that
 * outlasted the poll interval overlapped the next one, so the older read sent
 * last. Nothing upstream can protect against it — the act machine is correct and
 * `board.psi` is never cleared, so a `null` run on the rail after a running one
 * is a read from before the run, delivered after a read from after it.
 *
 * Everything here drives the stream through its own public surface: a `Request`,
 * a read under the test's control and the `data:` frames the response carries.
 * The ordering property is about the delivery and not about any one read, which
 * is why it is checked where both `/api/board` and `/api/product` get it from.
 */
describe('serving a node read as server-sent events', () => {
  /** The only field of the config this stream reads; the rest satisfies the type. */
  const config = (pollIntervalMs: number): DashboardConfig => ({
    nodeUrl: 'http://127.0.0.1:8081',
    gateUrl: 'http://127.0.0.1:8080',
    peerStatusUrls: [],
    order: [],
    pollIntervalMs,
    requestTimeoutMs: 2_000,
  });

  /** A state small enough to read in a failure message: one number, like an act. */
  interface Act {
    act: number;
  }

  const unreachable: Act = { act: -1 };

  it('never sends a state it read before one it has already sent', async () => {
    /* The node under the stream, moving on its own. Every read answers with the
       state the node was in when the read *started*, which is what makes a slow
       read a stale answer rather than merely a late one. */
    let act = 0;
    const moving = setInterval(() => {
      act += 1;
    }, 10);

    /* The second read is five polls long and the rest answer at once: ticks
       three onwards land while the second read is still out. The first read is
       awaited before the interval exists, so the overlap has to be scripted onto
       a later one. */
    const durationsMs = [0, 100];
    let reads = 0;
    const read = async (): Promise<Act> => {
      const seen = act;
      const index = reads;
      reads += 1;
      await delay(durationsMs[index] ?? 0);
      return { act: seen };
    };

    const stream = subscribe(config(20), read);
    try {
      await expect.poll(() => stream.events.length, { timeout: 10_000, interval: 10 }).toBeGreaterThanOrEqual(6);
    } finally {
      clearInterval(moving);
      await stream.close();
    }

    const delivered = stream.events.map((event) => event.act);
    const backwards = delivered.filter((value, index) => index > 0 && value < (delivered[index - 1] ?? 0));
    expect(backwards, `delivered: ${delivered.join(' → ')}`).toEqual([]);
  });

  it('reads the node once at a time, however long a read takes', async () => {
    let inFlight = 0;
    let atOnce = 0;
    let served = 0;
    const read = async (): Promise<Act> => {
      inFlight += 1;
      atOnce = Math.max(atOnce, inFlight);
      await delay(60);
      inFlight -= 1;
      served += 1;
      return { act: served };
    };

    const stream = subscribe(config(5), read);
    try {
      await expect.poll(() => stream.events.length, { timeout: 10_000, interval: 10 }).toBeGreaterThanOrEqual(4);
    } finally {
      await stream.close();
    }

    expect(atOnce).toBe(1);
  });

  it('sends an event only when the state changed', async () => {
    let act = 0;
    // Three reads of the same state, then a node that moved.
    const read = async (): Promise<Act> => {
      act += 1;
      return { act: act > 3 ? 2 : 1 };
    };

    const stream = subscribe(config(5), read);
    try {
      await expect.poll(() => stream.events.length, { timeout: 10_000, interval: 10 }).toBeGreaterThanOrEqual(2);
      await delay(50);
    } finally {
      await stream.close();
    }

    expect(stream.events).toEqual([{ act: 1 }, { act: 2 }]);
  });

  it('says the node did not answer, and leaves that state when it answers again', async () => {
    let reads = 0;
    const read = async (): Promise<Act> => {
      reads += 1;
      if (reads <= 2) throw new Error('the node did not answer');
      return { act: 7 };
    };

    const stream = subscribe(config(5), read);
    try {
      await expect.poll(() => stream.events.length, { timeout: 10_000, interval: 10 }).toBeGreaterThanOrEqual(2);
    } finally {
      await stream.close();
    }

    // The unreachable state once, not once per failed read, and then the node.
    expect(stream.events).toEqual([unreachable, { act: 7 }]);
  });

  it('stops reading the node when the client goes away', async () => {
    let reads = 0;
    const read = async (): Promise<Act> => {
      reads += 1;
      return { act: reads };
    };

    const stream = subscribe(config(5), read);
    await expect.poll(() => stream.events.length, { timeout: 10_000, interval: 10 }).toBeGreaterThanOrEqual(2);
    await stream.close();

    const whenClosed = reads;
    await delay(60);
    expect(reads).toBe(whenClosed);
  });

  interface Subscription {
    /** Every state the stream delivered, in the order it arrived. */
    readonly events: Act[];
    /** The client going away, which is how this stream is meant to end. */
    close: () => Promise<void>;
  }

  /** One subscription to `streamOf`, read the way the browser reads it. */
  function subscribe(settings: DashboardConfig, read: () => Promise<Act>): Subscription {
    const client = new AbortController();
    const request = new Request('http://dashboard.test/api/product', { signal: client.signal });
    const response = streamOf<Act>(request, settings, read, unreachable);
    const events: Act[] = [];
    const draining = drain(response, events);
    return {
      events,
      close: async (): Promise<void> => {
        client.abort();
        await draining;
      },
    };
  }

  /** The `data:` frames of a response, parsed into `into` until the stream ends. */
  async function drain(response: Response, into: Act[]): Promise<void> {
    const reader = response.body?.getReader();
    if (reader === undefined) return;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) into.push(JSON.parse(frame.replace(/^data: /, '')) as Act);
      }
    } catch {
      // The subscription was closed, which is how it is meant to end.
    }
  }

  function delay(delayMs: number): Promise<void> {
    return new Promise((next) => setTimeout(next, delayMs));
  }
});
