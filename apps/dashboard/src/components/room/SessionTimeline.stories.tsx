import type { Meta, StoryObj } from '@storybook/nextjs-vite';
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
