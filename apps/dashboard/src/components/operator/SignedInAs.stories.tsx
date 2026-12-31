import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { longNameOfficer, officer, operatorIdentity, viewer } from '../../fixtures/operator';
import { SignedInAs } from './SignedInAs';

const meta = {
  title: 'Operator console/8 — Signed in as',
  component: SignedInAs,
  parameters: {
    review: { order: ['Officer', 'Operator', 'Viewer', 'LongName'] },
    docs: {
      description: {
        component:
          'The block the Session Room and Receipts gain in their header, and the only thing those two screens gain. The role is a word, not a colour: three roles in three tints is a legend a reader has to learn.',
      },
    },
  },
  args: { identity: officer },
} satisfies Meta<typeof SignedInAs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Officer: Story = {};
export const Operator: Story = { args: { identity: operatorIdentity } };
export const Viewer: Story = { args: { identity: viewer } };
/** The longest name and provider the header has to hold. */
export const LongName: Story = {
  args: { identity: longNameOfficer },
  render: (args) => (
    <div style={{ width: 420 }}>
      <SignedInAs {...args} />
    </div>
  ),
};
