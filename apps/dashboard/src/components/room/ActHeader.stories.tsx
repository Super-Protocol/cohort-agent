import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import type { ActId } from '@/lib/room';
import { ActHeader } from './ActHeader';

const meta = {
  title: 'Room/Act header',
  component: ActHeader,
  parameters: {
    docs: {
      description: {
        component:
          'The one line that answers "what am I looking at". It is written to be *said*: SUP-1311 narrates the video from these sentences, so the header on screen and the voice-over are the same sentence rather than two descriptions of one picture.',
      },
    },
  },
  args: { act: 'question' },
} satisfies Meta<typeof ActHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

const ACTS: ActId[] = ['opening', 'question', 'laboratories', 'exchange', 'answer', 'proof'];

/** All six, in order, which is also the narration script. */
export const EveryAct: Story = {
  render: () => (
    <div className="grid w-[1600px] gap-3">
      {ACTS.map((act) => (
        <ActHeader key={act} act={act} className="border border-border" />
      ))}
    </div>
  ),
};

/** At the laptop width, where the tail is the first thing to truncate. */
export const Narrow: Story = {
  render: () => (
    <div className="grid w-[900px] gap-3">
      {ACTS.map((act) => (
        <ActHeader key={act} act={act} className="border border-border" />
      ))}
    </div>
  ),
};
