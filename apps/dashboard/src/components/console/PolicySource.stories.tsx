import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { cedarSource, policyFiles } from '../../fixtures/product';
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
  args: { files: policyFiles },
} satisfies Meta<typeof PolicySource>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { files: policyFiles },
  render: (args) => (
    <div className="h-[32rem] w-[30rem]">
      <PolicySource {...args} />
    </div>
  ),
};

/** A set of several files: each under its own name, and the pane scrolls. */
export const Long: Story = {
  args: {
    files: [
      { file: 'clinic.cedar', text: cedarSource },
      { file: 'passport-ceiling.cedar', text: cedarSource },
    ],
  },
  render: (args) => (
    <div className="h-[32rem] w-[30rem]">
      <PolicySource {...args} />
    </div>
  ),
};
