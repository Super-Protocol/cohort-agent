import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { requesterPeer } from '../../fixtures/product';
import { admittedPeer, blockedPeer, declinedPeer, pendingPeer } from '../../fixtures/session';
import { PeerTable } from './PeerTable';

const REQUESTS: Record<string, string> = {
  Pharma: 'Cohort count, range, groups of 10',
  'Lab A': 'Sealed overlap count, groups of 10',
  'Lab B': 'Counter-proposal: groups of 50',
  'Lab C': 'Handshake, stopped at the version check',
};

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
  args: { peers: [requesterPeer, admittedPeer, declinedPeer, blockedPeer], requests: REQUESTS },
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

/** A peer in the pack that has never been contacted. */
export const WithUncontacted: Story = {
  args: { peers: [requesterPeer, admittedPeer, pendingPeer], requests: REQUESTS },
  render: (args) => (
    <div className="max-w-5xl">
      <PeerTable {...args} />
    </div>
  ),
};
