import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, waitFor } from 'storybook/test';
import { copy } from '@/copy/dashboard';
import { boardLabs } from '@/fixtures/session';
import { LiveBoard } from './LiveBoard';
import { SceneFrame } from './SceneFrame';

/**
 * The live board, driven by a stream.
 *
 * What these stories check is the one piece the scene stories cannot: that the
 * screen's three states follow the stream and nothing else. Nothing yet, the node
 * unreachable, or a board the node sent — and the two cases the recording depends
 * on: a stream which drops does **not** leave the last board on screen, and
 * "unreachable" is a state the screen leaves on its own once the node answers
 * again (SUP-1294).
 *
 * The stream is a stub `EventSource` the story drives, so the test is of this
 * component and not of the network. What it carries is a fixture board, the same
 * one the scene stories render; the live wiring itself is covered end to end
 * against five real nodes in `e2e/three-outcomes.spec.ts`.
 */

/** The smallest `EventSource` that satisfies this component, under the story's control. */
class ScriptedEventSource extends EventTarget {
  static last: ScriptedEventSource | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    super();
    ScriptedEventSource.last = this;
  }

  send(payload: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }

  fail(): void {
    this.onerror?.(new Event('error'));
  }

  close(): void {
    this.closed = true;
  }
}

function withScriptedStream<T>(story: () => T): T {
  (globalThis as { EventSource?: unknown }).EventSource = ScriptedEventSource;
  return story();
}

const meta = {
  title: 'Board/LiveBoard',
  component: LiveBoard,
  parameters: {
    review: {
      order: ['WaitingForTheNode', 'NodeUnreachable', 'StateFromTheNode', 'StreamDropped', 'StreamRecovers'],
    },
    docs: {
      description: {
        component:
          'The filmed screen as it is actually served: subscribed to /api/board, with no state of its own that survives a disconnect.',
      },
    },
  },
  decorators: [
    (Story) =>
      withScriptedStream(() => (
        <SceneFrame>
          <Story />
        </SceneFrame>
      )),
  ],
} satisfies Meta<typeof LiveBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Before the first event: the dashboard has nothing, and says so. */
export const WaitingForTheNode: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText(copy.common.loading)).toBeVisible();
  },
};

/** The stream could not be opened. */
export const NodeUnreachable: Story = {
  play: async ({ canvas }) => {
    ScriptedEventSource.last?.fail();
    await waitFor(() => expect(canvas.getByText(copy.common.unreachable)).toBeVisible());
  },
};

/** One event, one board. Everything on it came out of that event. */
export const StateFromTheNode: Story = {
  play: async ({ canvas }) => {
    ScriptedEventSource.last?.send({ board: boardLabs });
    await waitFor(() => expect(canvas.getByText(copy.handshake.subtitle)).toBeVisible());
  },
};

/**
 * The stream drops after a board was on screen.
 *
 * The board must go. A dashboard that kept drawing a node that had gone away
 * would be showing a claim nobody can check any more, which is the one failure
 * mode a recording of verifiable claims cannot have.
 */
export const StreamDropped: Story = {
  play: async ({ canvas }) => {
    const stream = ScriptedEventSource.last;
    stream?.send({ board: boardLabs });
    await waitFor(() => expect(canvas.getByText(copy.handshake.subtitle)).toBeVisible());

    stream?.fail();
    await waitFor(() => expect(canvas.getByText(copy.common.unreachable)).toBeVisible());
    await expect(canvas.queryByText(copy.handshake.subtitle)).toBeNull();
  },
};

/**
 * The node comes back, and so does the board.
 *
 * The defect SUP-1294 was filed for: a board open across its node's restart read
 * "Node unreachable" for the whole arc while `GET /api/board` on the same
 * hostname served a full board, because the browser had closed the stream for
 * good rather than reconnecting. The subscription opens the next one itself, so
 * the screen recovers the way a reload recovered it.
 *
 * The wait is generous because a real timer is running: the first retry is a
 * second away (`BOARD_RETRY_DELAYS_MS`), and the schedule itself is checked
 * exactly in `src/lib/board/stream.spec.ts`.
 */
export const StreamRecovers: Story = {
  play: async ({ canvas }) => {
    const dropped = ScriptedEventSource.last;
    dropped?.send({ board: boardLabs });
    await waitFor(() => expect(canvas.getByText(copy.handshake.subtitle)).toBeVisible());

    dropped?.fail();
    await waitFor(() => expect(canvas.getByText(copy.common.unreachable)).toBeVisible());
    await expect(dropped?.closed).toBe(true);

    await waitFor(() => expect(ScriptedEventSource.last).not.toBe(dropped), { timeout: 5_000 });
    ScriptedEventSource.last?.send({ board: boardLabs });
    await waitFor(() => expect(canvas.getByText(copy.handshake.subtitle)).toBeVisible());
  },
};
