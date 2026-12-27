import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { admittedPeer, blockedPeer, declinedPeer, labCDigestMismatch, pendingPeer } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { PeerHandshakeCard } from './PeerHandshakeCard';

const meta = {
  title: 'Handshake/PeerHandshakeCard',
  component: PeerHandshakeCard,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <div className="max-w-md">
          <Story />
        </div>
      </IdentifierProvider>
    ),
  ],
  args: { handshake: admittedPeer },
  parameters: {
    docs: {
      description: {
        component:
          'One peer, the same four checks every time, stopping where the protocol stops it. The detail panel below the steps is what the outcome earns: the engine diagnostic for DECLINED, the digest difference for BLOCKED, nothing extra for ADMITTED.',
      },
    },
  },
} satisfies Meta<typeof PeerHandshakeCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Admitted: Story = {};

export const Declined: Story = { args: { handshake: declinedPeer } };

export const Blocked: Story = { args: { handshake: blockedPeer } };

/**
 * BLOCKED when the changed line could not be supplied honestly. The digest
 * mismatch is the verifiable part and the card stands on it alone; nothing is
 * reconstructed to fill the space.
 */
export const BlockedWithoutTheDiff: Story = {
  args: {
    handshake: {
      ...blockedPeer,
      digestMismatch: {
        observed: labCDigestMismatch.observed,
        approved: labCDigestMismatch.approved,
      },
    },
  },
};

/** Mid-handshake: no outcome yet, and the card does not pre-announce one. */
export const InProgress: Story = { args: { handshake: pendingPeer } };

/** An evidence fetch that never answered: failure at the first step, nothing after it. */
export const UnreachablePeer: Story = {
  args: {
    handshake: {
      peer: { ...blockedPeer.peer, name: 'Lab C', evidenceFresh: false, channelEstablished: false },
      steps: [
        { id: 'evidence', state: 'fail', detail: 'evidence host did not answer within 5 s' },
        { id: 'chain', state: 'skipped' },
        { id: 'digest', state: 'skipped' },
        { id: 'boundary', state: 'skipped' },
      ],
      outcome: 'BLOCKED',
      spanId: 'b7e04a19',
    },
  },
};

export const Narrow390Blocked: Story = {
  args: { handshake: blockedPeer },
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
