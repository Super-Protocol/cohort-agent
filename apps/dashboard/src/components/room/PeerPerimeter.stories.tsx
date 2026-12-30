import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { reasonOf } from '@/lib/room';
import { blockedAtChain, blockedAtEvidence } from '../../fixtures/product';
import { admittedPeer, blockedPeer, declinedPeer, passport, pendingPeer } from '../../fixtures/session';
import { PeerPerimeter } from './PeerPerimeter';

const meta = {
  title: 'Room/Peer perimeter',
  component: PeerPerimeter,
  parameters: {
    docs: {
      description: {
        component:
          'A peer organization, as the organization running the screen sees it. Before a handshake there is nothing true to say about a peer except that it has a boundary of its own and that four checks are about to run — so that is what the not-contacted state shows, instead of an empty card. Its own boundary is never shown before contact: this node does not know it yet.',
      },
    },
  },
  args: { peer: admittedPeer, reason: reasonOf(admittedPeer) },
} satisfies Meta<typeof PeerPerimeter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three outcomes and the state before any of them. */
export const EveryState: Story = {
  render: () => (
    <div className="canvas-plane grid grid-cols-4 gap-5 p-7">
      <PeerPerimeter peer={admittedPeer} reason={reasonOf(admittedPeer, passport.scope)} />
      <PeerPerimeter peer={declinedPeer} reason={reasonOf(declinedPeer, passport.scope)} />
      <PeerPerimeter peer={blockedPeer} reason={reasonOf(blockedPeer, passport.scope)} />
      <PeerPerimeter peer={pendingPeer} reason={reasonOf(pendingPeer, passport.scope)} showIntro />
    </div>
  ),
};

/** With the engine's own line behind the details disclosure. */
export const WithDetails: Story = {
  render: () => (
    <div className="canvas-plane grid w-[28rem] p-7">
      <PeerPerimeter
        peer={declinedPeer}
        reason={reasonOf(declinedPeer, passport.scope)}
        details={
          <p className="text-xs text-muted-foreground">
            {declinedPeer.diagnostic?.reason} · {declinedPeer.diagnostic?.policyIds.join(', ')}
          </p>
        }
      />
    </div>
  ),
};

/** Once the answer exists, a laboratory that did not answer it is one line. */
export const Compact: Story = {
  render: () => (
    <div className="canvas-plane grid w-80 gap-3 p-7">
      <PeerPerimeter peer={declinedPeer} reason={reasonOf(declinedPeer, passport.scope)} variant="compact" />
      <PeerPerimeter peer={blockedPeer} reason={reasonOf(blockedPeer, passport.scope)} variant="compact" />
    </div>
  ),
};

/**
 * The same outcome for three different reasons.
 *
 * The sentence is keyed on the check that stopped the handshake, so a peer
 * blocked at the proof does not read "running an unapproved version" — the
 * failure this release exists to prevent.
 */
export const BlockedForThreeReasons: Story = {
  render: () => (
    <div className="canvas-plane grid grid-cols-3 gap-5 p-7">
      <PeerPerimeter peer={blockedAtEvidence} reason={reasonOf(blockedAtEvidence)} />
      <PeerPerimeter peer={blockedAtChain} reason={reasonOf(blockedAtChain)} />
      <PeerPerimeter peer={blockedPeer} reason={reasonOf(blockedPeer)} />
    </div>
  ),
};
