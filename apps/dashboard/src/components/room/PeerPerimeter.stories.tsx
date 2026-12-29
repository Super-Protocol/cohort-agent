import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { product } from '@/copy/product';
import { admittedPeer, blockedPeer, declinedPeer, pendingPeer } from '../../fixtures/session';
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
  args: { peer: admittedPeer, reason: product.outcome.admitted.line },
} satisfies Meta<typeof PeerPerimeter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three outcomes and the state before any of them. */
export const EveryState: Story = {
  render: () => (
    <div className="canvas-plane grid grid-cols-4 gap-5 p-7">
      <PeerPerimeter peer={admittedPeer} reason={product.outcome.admitted.line} />
      <PeerPerimeter peer={declinedPeer} reason={product.outcome.declined.line} />
      <PeerPerimeter peer={blockedPeer} reason={product.outcome.blocked.line} />
      <PeerPerimeter peer={pendingPeer} reason={product.outcome.waiting.line} showIntro />
    </div>
  ),
};

/** With the engine's own line behind the details disclosure. */
export const WithDetails: Story = {
  render: () => (
    <div className="canvas-plane grid w-[28rem] p-7">
      <PeerPerimeter
        peer={declinedPeer}
        reason={product.outcome.declined.line}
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
      <PeerPerimeter peer={declinedPeer} reason={product.outcome.declined.line} variant="compact" />
      <PeerPerimeter peer={blockedPeer} reason={product.outcome.blocked.line} variant="compact" />
    </div>
  ),
};
