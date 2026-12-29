import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { cedarSource } from '../../fixtures/product';
import { PolicySource } from './PolicySource';

const meta = {
  title: 'Console/Policy source',
  component: PolicySource,
  parameters: {
    docs: {
      description: {
        component:
          'The signed Cedar set exactly as it was loaded. It is never re-formatted: the meaning hash covers these characters, and a pretty-printer that changed one of them would show a policy that is not the policy any peer agreed to.',
      },
    },
  },
  args: { source: cedarSource },
} satisfies Meta<typeof PolicySource>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="h-[32rem] w-[30rem]">
      <PolicySource {...args} />
    </div>
  ),
};

/** A set longer than the panel scrolls; it is never truncated. */
export const Long: Story = {
  args: { source: `${cedarSource}\n\n${cedarSource}` },
  render: (args) => (
    <div className="h-[32rem] w-[30rem]">
      <PolicySource {...args} />
    </div>
  ),
};
