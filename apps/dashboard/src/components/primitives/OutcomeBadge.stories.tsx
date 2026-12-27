import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { OutcomeBadge } from './OutcomeBadge';

const meta = {
  title: 'Primitives/OutcomeBadge',
  component: OutcomeBadge,
  parameters: {
    docs: {
      description: {
        component:
          'The three outcomes a handshake can show. ERROR is deliberately not a variant: the protocol has it, the screen never renders it as a decision.',
      },
    },
  },
  args: { outcome: 'ADMITTED' },
} satisfies Meta<typeof OutcomeBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllThree: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <OutcomeBadge outcome="ADMITTED" />
      <OutcomeBadge outcome="DECLINED" />
      <OutcomeBadge outcome="BLOCKED" />
    </div>
  ),
};

/** The size used on the handshake card at camera distance. */
export const Large: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <OutcomeBadge outcome="ADMITTED" size="lg" />
      <OutcomeBadge outcome="DECLINED" size="lg" />
      <OutcomeBadge outcome="BLOCKED" size="lg" />
    </div>
  ),
};

/** Grayscale: the glyph has to carry the outcome when the colour does not. */
export const WithoutColour: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3" style={{ filter: 'grayscale(1)' }}>
      <OutcomeBadge outcome="ADMITTED" size="lg" />
      <OutcomeBadge outcome="DECLINED" size="lg" />
      <OutcomeBadge outcome="BLOCKED" size="lg" />
    </div>
  ),
};
