import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { verifyChecks, verifyChecksIncomplete } from '../../fixtures/product';
import { CheckList } from './CheckList';

const meta = {
  title: 'Receipts/Check list',
  component: CheckList,
  parameters: {
    docs: {
      description: {
        component:
          'The ten steps `verify` runs, in its own order, in a person’s words. A check that could not be decided is marked `unproven` rather than being quietly counted as a pass.',
      },
    },
  },
  args: { checks: verifyChecks },
} satisfies Meta<typeof CheckList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllPassed: Story = {
  render: (args) => (
    <div className="w-[36rem]">
      <CheckList {...args} />
    </div>
  ),
};

/** One claim that could not be checked either way. */
export const OneUnproven: Story = {
  args: { checks: verifyChecksIncomplete },
  render: (args) => (
    <div className="w-[36rem]">
      <CheckList {...args} />
    </div>
  ),
};

/** One failure, which is what makes the verdict NOT VERIFIED. */
export const OneFailed: Story = {
  args: { checks: verifyChecks.map((check) => (check.id === 'signatures' ? { ...check, state: 'fail' } : check)) },
  render: (args) => (
    <div className="w-[36rem]">
      <CheckList {...args} />
    </div>
  ),
};

/** A run still in progress. */
export const Running: Story = {
  args: { checks: verifyChecks.map((check, index) => ({ ...check, state: index < 4 ? 'pass' : 'pending' })) },
  render: (args) => (
    <div className="w-[36rem]">
      <CheckList {...args} />
    </div>
  ),
};
