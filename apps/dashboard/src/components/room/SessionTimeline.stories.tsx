import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { eventsAt, eventsEarly, eventsUnknownSpan } from '../../fixtures/product';
import { SessionTimeline } from './SessionTimeline';

const meta = {
  title: 'Room/Session timeline',
  component: SessionTimeline,
  parameters: {
    docs: {
      description: {
        component:
          'The whole session at once, under the act that is happening now. The audit board showed one act at a time, so a viewer never saw the shape of the session. Every line comes from the node — the screen composes none of them, which is what keeps the rail receipt-true.',
      },
    },
  },
  args: { events: eventsAt('laboratories') },
} satisfies Meta<typeof SessionTimeline>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MidSession: Story = {
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

/** One receipt written, five acts ahead: most of a session is in the future. */
export const JustOpened: Story = {
  args: { events: eventsEarly },
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

export const Finished: Story = {
  args: { events: eventsAt('answer') },
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

/** A session with nothing in it yet. */
export const Empty: Story = {
  args: { events: [] },
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

/**
 * A span name this release has no sentence for.
 *
 * It is rendered raw — the row says which receipt it is and claims nothing
 * about what it means. A node that starts writing a new span does not need a
 * frontend release to stop telling the truth.
 */
export const UnknownSpan: Story = {
  args: { events: eventsUnknownSpan },
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

/**
 * The rail at the laptop breakpoint, where every chip used to be drawn below
 * the panel's own wall (SUP-1340).
 *
 * 1400px is what a 1440 room leaves the rail inside its padding, and `h-44` is
 * the band the room gives it. At that width some sentences wrap to two lines,
 * and `auto-cols-fr` gives every entry the height of the tallest one — so one
 * wrapped sentence decides whether *every* receipt chip is inside the rail or
 * under it. The play function is the assertion: a rail that names a receipt it
 * cannot show is the cropped frame this design exists to remove.
 */
export const Laptop: Story = {
  args: { events: eventsAt('answer') },
  render: (args) => (
    <div className="h-44 w-[1400px]">
      <SessionTimeline {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const rail = canvasElement.querySelector('ol')?.closest('section');
    expect(rail).not.toBeNull();
    const wall = (rail as HTMLElement).getBoundingClientRect();
    const entries = [...(rail as HTMLElement).querySelectorAll('li')];

    /* The case only exists where a sentence wraps, so the story asserts it is
       still the case: `leading-snug` at `text-sm` is 20px a line. */
    const sentences = entries.map((entry) => entry.querySelectorAll('p')[1]);
    expect(sentences.some((line) => line !== undefined && line.getBoundingClientRect().height > 30)).toBe(true);

    // Every entry, and every receipt chip in it, inside the rail's own wall.
    for (const entry of entries) {
      expect(entry.getBoundingClientRect().bottom).toBeLessThanOrEqual(wall.bottom);
    }
    const chips = (rail as HTMLElement).querySelectorAll('li p span.font-mono');
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.getBoundingClientRect().bottom).toBeLessThanOrEqual(wall.bottom);
    }
  },
};
