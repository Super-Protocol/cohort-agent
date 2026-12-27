import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { TrustedChannel } from './TrustedChannel';

const meta = {
  title: 'Board/TrustedChannel',
  component: TrustedChannel,
  args: { active: true },
} satisfies Meta<typeof TrustedChannel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BothStates: Story = {
  render: () => (
    <div className="flex max-w-lg flex-col gap-6">
      <TrustedChannel active />
      <TrustedChannel active={false} />
      <div className="flex gap-8">
        <TrustedChannel active orientation="vertical" />
        <TrustedChannel active={false} orientation="vertical" />
      </div>
    </div>
  ),
};
