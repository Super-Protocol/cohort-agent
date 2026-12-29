import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { sessionEvents } from '../../fixtures/product';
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
  args: { events: sessionEvents(3) },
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

/** One entry done, five ahead: most of a session is still in the future. */
export const JustOpened: Story = {
  args: { events: sessionEvents(0) },
  render: (args) => (
    <div className="h-44 w-[1600px]">
      <SessionTimeline {...args} />
    </div>
  ),
};

export const Finished: Story = {
  args: { events: sessionEvents(5) },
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
