import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import {
  eventsAt,
  eventsEarly,
  roomAnswer,
  roomAnswerSuppressed,
  roomExchange,
  roomLaboratories,
  roomLongText,
  roomQuestion,
} from '../../fixtures/product';
import { SessionRoom } from './SessionRoom';

const TITLE = 'Cohort feasibility — brief BRF-0042';
const SUBTITLE = 'Session s-cohort · five organizations · opened 20:39:04 UTC';

/**
 * The frame is a fixed stage so that a reviewer sees the composition at the size
 * it is designed for. 1920 × 1080 is the recording; 1080 is also a desk screen.
 */
function Stage({
  children,
  width = 1920,
  height = 1080,
}: {
  children: React.ReactNode;
  width?: number;
  height?: number;
}) {
  return (
    <div style={{ width, height }} className="overflow-hidden rounded-xl border border-border">
      {children}
    </div>
  );
}

const meta = {
  title: 'Session Room/Session Room',
  component: SessionRoom,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Question', 'Laboratories', 'Exchange', 'Answer', 'Laptop1440', 'Suppressed', 'LongText'] },
    docs: {
      description: {
        component:
          'One organization’s view of one session. The node knows its own inside and every peer from the outside, so one perimeter is open and the rest are seen through their four checks, their channel and the envelopes that crossed. The act only changes the column widths — nothing unmounts between scenes.',
      },
    },
  },
  args: { title: TITLE, subtitle: SUBTITLE, elapsed: '02:23', running: true },
} satisfies Meta<typeof SessionRoom>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Act 2: the agent is reading its own records and nothing has left. */
export const Question: Story = {
  args: { board: roomQuestion, events: eventsAt('question') },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** Act 3: one question, three boundaries, three outcomes in one frame. */
export const Laboratories: Story = {
  args: { board: roomLaboratories, events: eventsAt('laboratories'), elapsed: '03:10' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** Act 4: the sealed exchange, with the count inside the clinic's wall only. */
export const Exchange: Story = {
  args: { board: roomExchange, events: eventsAt('exchange'), elapsed: '04:02' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** Act 5: the answer, in the sponsor's perimeter. */
export const Answer: Story = {
  args: { board: roomAnswer, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** The laptop breakpoint: same composition, third tier of detail folded away. */
export const Laptop1440: Story = {
  args: { board: roomLaboratories, events: eventsAt('laboratories'), elapsed: '03:10' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** Below the agreed minimum: a legitimate answer, not an error. */
export const Suppressed: Story = {
  args: { board: roomAnswerSuppressed, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** The longest plausible string in every slot that takes one. */
export const LongText: Story = {
  args: { board: roomLongText, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** A session that has only just opened: most of the rail is still ahead. */
export const EarlySession: Story = {
  args: { board: roomQuestion, events: eventsEarly, elapsed: '00:21' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};
