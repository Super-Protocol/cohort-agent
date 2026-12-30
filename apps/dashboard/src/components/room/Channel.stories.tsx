import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import type { ChannelState } from '@/lib/room';
import { Channel } from './Channel';

const meta = {
  title: 'Room/Channel',
  component: Channel,
  parameters: {
    docs: {
      description: {
        component:
          'The connection between two perimeters. It runs wall to wall and is thick enough to read on a still frame — the first version was a dashed stub with a pill over it and read as decoration. State is derived from the handshake outcome and never stored.',
      },
    },
  },
  args: { state: 'live' },
} satisfies Meta<typeof Channel>;

export default meta;
type Story = StoryObj<typeof meta>;

const STATES: ChannelState[] = ['idle', 'live', 'declined', 'cut'];

/** All four states, each between two walls so the gap is the real one. */
export const States: Story = {
  render: () => (
    <div className="canvas-plane grid gap-6 p-7">
      {STATES.map((state) => (
        <div key={state} className="grid h-20 grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] items-stretch">
          <div className="wall rounded-2xl border-wall bg-floor" />
          <Channel state={state} />
          <div className="wall rounded-2xl border-wall bg-floor" />
        </div>
      ))}
    </div>
  ),
};

/** A message on the wire. Only a live channel ever carries one. */
export const Carrying: Story = {
  render: () => (
    <div className="canvas-plane grid h-24 grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] items-stretch p-7">
      <div className="wall rounded-2xl border-wall-live bg-floor" />
      <Channel state="live" carrying="CohortResult" showLabel={false} />
      <div className="wall rounded-2xl border-wall-live bg-floor" />
    </div>
  ),
};

/**
 * The travel's two end keyframes, pinned.
 *
 * The envelope is centred on the point it has reached, so a travel that runs the
 * full width of the lane leaves half of its 1.5 rem body outside the lane at each
 * end of every loop, and whichever frame the camera takes there has it cropped by
 * the wall it is about to reach — QA caught it once in five captures of the answer
 * scene (SUP-1345). A loop is not something a screenshot can be relied on to
 * catch, so the end keyframes are asserted instead of filmed: the animation is
 * paused, moved to each end of its own timeline, and the envelope measured
 * against the line it rides.
 */
export const TravelEnds: Story = {
  render: () => (
    <div className="canvas-plane grid h-24 grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] items-stretch p-7">
      <div className="wall rounded-2xl border-wall-live bg-floor" />
      <Channel state="live" carrying="CohortResult" showLabel={false} />
      <div className="wall rounded-2xl border-wall-live bg-floor" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    /* The nearest `div` ancestor is the channel's own root: everything the
       component puts between it and the envelope is a `span`. */
    const envelopes = Array.from(canvasElement.querySelectorAll<HTMLElement>('.animate-envelope-travel'));
    expect(envelopes.length).toBeGreaterThan(0);

    for (const envelope of envelopes) {
      const lane = envelope.closest('div');
      expect(lane).not.toBeNull();
      const travel = envelope.getAnimations().at(0);
      expect(travel).toBeDefined();
      if (travel === undefined) return;
      travel.pause();
      /* The travel loops, and seeking a paused infinite animation to its
         duration lands on the first frame of the next iteration — which is
         `from` again, so both seeks below would measure the same end and the
         right one, the end the Clinic's wall clips, would have nothing behind
         it (CTO, SUP-1345). One iteration, filled at both ends, makes
         `currentTime = duration` the last frame it actually is. */
      travel.effect?.updateTiming({ iterations: 1, fill: 'both' });

      const duration = travel.effect?.getComputedTiming().duration;
      expect(typeof duration).toBe('number');

      for (const at of [0, duration as number]) {
        travel.currentTime = at;
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const body = envelope.getBoundingClientRect();
        const line = (lane as HTMLElement).getBoundingClientRect();
        // Half a pixel, because a lane of odd width centres on a half pixel.
        expect(body.left).toBeGreaterThanOrEqual(line.left - 0.5);
        expect(body.right).toBeLessThanOrEqual(line.right + 0.5);
      }
    }
  },
};

/**
 * A cut channel, close up: two ends, a gap, nothing joining them.
 *
 * What the eye must not be able to do here is follow a route across. The mark
 * this replaces was a chevron drawn over an unbroken line, and at 12× it read as
 * a bridge with a kink in it (QA, SUP-1345) — so the assertion is on the gap
 * itself: two segments, neither of which reaches the middle.
 */
export const Cut: Story = {
  render: () => (
    <div className="canvas-plane grid h-20 grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] items-stretch p-7">
      <div className="wall rounded-2xl border-wall bg-floor" />
      <Channel state="cut" showLabel={false} />
      <div className="wall rounded-2xl border-wall bg-floor" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const channels = Array.from(canvasElement.querySelectorAll<HTMLElement>('.channel-line')).map(
      (segment) => segment.closest('div') as HTMLElement,
    );
    expect(channels.length).toBeGreaterThan(0);

    for (const channel of new Set(channels)) {
      const segments = Array.from(channel.querySelectorAll<HTMLElement>('.channel-line'));
      expect(segments).toHaveLength(2);

      const lane = channel.getBoundingClientRect();
      const middle = lane.left + lane.width / 2;
      const boxes = segments.map((segment) => segment.getBoundingClientRect());
      const left = boxes.at(0);
      const right = boxes.at(1);
      if (left === undefined || right === undefined) return;
      expect(left.right).toBeLessThan(middle);
      expect(right.left).toBeGreaterThan(middle);
      // The gap reads as a break rather than as a seam: `--channel-gap` is
      // 1.25 rem, and anything under a fifth of that is a hairline.
      expect(right.left - left.right).toBeGreaterThanOrEqual(16);
    }
  },
};

/** Three stacked channels, which is what the laboratory column looks like. */
export const Stacked: Story = {
  render: () => (
    <div className="canvas-plane flex h-72 flex-col gap-4 p-7">
      {(['live', 'declined', 'cut'] as ChannelState[]).map((state) => (
        <Channel key={state} state={state} className="flex-1" />
      ))}
    </div>
  ),
};
