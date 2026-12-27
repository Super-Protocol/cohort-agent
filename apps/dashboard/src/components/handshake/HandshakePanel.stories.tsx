import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { admittedPeer, blockedPeer, declinedPeer, pendingPeer } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { HandshakePanel } from './HandshakePanel';

const meta = {
  title: 'Handshake/HandshakePanel',
  component: HandshakePanel,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <Story />
      </IdentifierProvider>
    ),
  ],
  args: { peers: [admittedPeer, declinedPeer, blockedPeer] },
  parameters: {
    review: { order: ['ThreeOutcomes', 'AllStillRunning', 'NoPeersYet', 'Narrow390'] },
    docs: {
      description: {
        component:
          'The main scene of the storyboard: three labs, one mechanism, three answers. Side by side is the whole argument — the same four rows in each column make the difference between the outcomes legible without narration.',
      },
    },
  },
} satisfies Meta<typeof HandshakePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ThreeOutcomes: Story = {};

export const AllStillRunning: Story = {
  args: {
    peers: [
      pendingPeer,
      { ...pendingPeer, peer: { ...pendingPeer.peer, name: 'Lab B', hostname: 'lab-b.conf-apps.superprotocol.dev' } },
      { ...pendingPeer, peer: { ...pendingPeer.peer, name: 'Lab C', hostname: 'lab-c.conf-apps.superprotocol.dev' } },
    ],
  },
};

/** Before any peer has been contacted. The panel states the absence. */
export const NoPeersYet: Story = { args: { peers: [] } };

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
