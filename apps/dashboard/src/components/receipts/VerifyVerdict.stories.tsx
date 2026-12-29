import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { VerifyVerdict } from './VerifyVerdict';

const ANCHOR = 'sha256:4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63';
const NOTE = 'pinned 26 Dec, before the session opened';

const meta = {
  title: 'Receipts/Verdict',
  component: VerifyVerdict,
  parameters: {
    docs: {
      description: {
        component:
          'What `verify` concluded, in the CLI’s own three words. The three are never conflated and never softened: INCOMPLETE means a claim could not be checked either way, which is not a failure and not a pass.',
      },
    },
  },
  args: { verdict: 'VERIFIED', anchor: ANCHOR, anchorNote: NOTE },
} satisfies Meta<typeof VerifyVerdict>;

export default meta;
type Story = StoryObj<typeof meta>;

/** All three, which is the only way to see that they are three. */
export const EveryVerdict: Story = {
  render: (args) => (
    <div className="grid w-[1400px] gap-4">
      <VerifyVerdict {...args} verdict="VERIFIED" />
      <VerifyVerdict {...args} verdict="INCOMPLETE" />
      <VerifyVerdict {...args} verdict="NOT VERIFIED" />
    </div>
  ),
};

/** Grayscale: the word has to carry the verdict when the colour cannot. */
export const WithoutColour: Story = {
  render: (args) => (
    <div className="grid w-[1400px] gap-4" style={{ filter: 'grayscale(1)' }}>
      <VerifyVerdict {...args} verdict="VERIFIED" />
      <VerifyVerdict {...args} verdict="NOT VERIFIED" />
    </div>
  ),
};
