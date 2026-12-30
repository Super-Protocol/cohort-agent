import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { peerRows } from '../../fixtures/product';
import { PeerTable } from './PeerTable';

const meta = {
  title: 'Console/Peer table',
  component: PeerTable,
  parameters: {
    docs: {
      description: {
        component:
          'Who may ask this organization anything, and the version it approved for each. The version column is the fact that produces a BLOCKED: a peer whose running version differs from the approved one is named here before a session ever stops at the third check.',
      },
    },
  },
  args: { peers: peerRows.slice(0, 4) },
} satisfies Meta<typeof PeerTable>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="max-w-5xl">
      <PeerTable {...args} />
    </div>
  ),
};

/** A peer the officer approved and nobody has asked: no decision, no version observed. */
export const WithUncontacted: Story = {
  args: { peers: peerRows },
  render: (args) => (
    <div className="max-w-5xl">
      <PeerTable {...args} />
    </div>
  ),
};
