import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { resultOverflowing, resultRange, resultSuppressed } from '../../fixtures/session';
import { AnswerCard } from './AnswerCard';

const meta = {
  title: 'Room/Answer',
  component: AnswerCard,
  parameters: {
    docs: {
      description: {
        component:
          'The answer as it reached the sponsor. The card never rounds, bands or derives anything: the count was bounded once, by the egress gateway, and a screen that bounded it a second time could disagree with the receipt. Suppression is a first-class answer, not an error.',
      },
    },
  },
  args: { result: resultRange },
} satisfies Meta<typeof AnswerCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Range: Story = {
  render: (args) => (
    <div className="max-w-md">
      <AnswerCard {...args} />
    </div>
  ),
};

/** Fewer than the agreed minimum: no number was sent at all. */
export const Suppressed: Story = {
  args: { result: resultSuppressed },
  render: (args) => (
    <div className="max-w-md">
      <AnswerCard {...args} />
    </div>
  ),
};

/** Before an answer exists. The sponsor's perimeter is never blank. */
export const NoAnswerYet: Story = {
  args: { result: undefined },
  render: (args) => (
    <div className="max-w-md">
      <AnswerCard {...args} />
    </div>
  ),
};

/** The widest band a gateway can emit, in the narrowest column. */
export const Overflowing: Story = {
  args: { result: resultOverflowing },
  render: (args) => (
    <div className="max-w-xs">
      <AnswerCard {...args} />
    </div>
  ),
};
