import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { product } from '../../copy/product';
import { approvedPeers, fetchedPeer, officer, stalePeer, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { PeersPage } from './PeersPage';

const SCROLLS = ['main'];

const HREFS = {
  home: '/',
  boundary: '/console',
  versions: '/console/versions',
  peers: '/console/peers',
  sources: '/console/sources',
  settings: '/console/settings',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/3 — Peers',
  component: PeersPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Idle', 'Fetching', 'Evidence', 'StaleEvidence', 'Approving', 'Failed', 'Viewer', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'Onboarding a peer by hand. The flow where only two of the four checks can be answered: approved version is the decision being taken, and whether both rules agree happens between two enclaves at the handshake. Neither is drawn as passed.',
      },
    },
  },
  args: { identity: officer, peers: approvedPeers },
} satisfies Meta<typeof PeersPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Frame({
  children,
  identity = officer,
  width,
  height,
}: {
  children: React.ReactNode;
  identity?: typeof officer;
  width?: number;
  height?: number;
}) {
  return (
    <Stage width={width} height={height}>
      <ConsoleShell
        identity={identity}
        organizationName={clinic.name}
        evidenceDigest={clinic.evidenceDigest}
        active="peers"
        hrefs={HREFS}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

/** Who may ask already, and the field that adds one. */
export const Idle: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame>
      <PeersPage {...args} stage="idle" />
    </Frame>
  ),
};

/** A public request to a well-known endpoint, and the note that says it is one. */
export const Fetching: Story = {
  args: { hostname: fetchedPeer.hostname, stage: 'fetching' },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/**
 * The evidence came back. Two checks answered, two not, and the card says which.
 */
export const Evidence: Story = {
  args: { hostname: fetchedPeer.hostname, evidence: fetchedPeer, stage: 'evidence' },
  play: async (context) => {
    const { canvas } = context;
    // The four names are on the frame, and the two that cannot be answered here
    // are named as such rather than left to the colour of a bar.
    await expect(canvas.getByText(operator.peers.decidedLater, { exact: false })).toBeInTheDocument();
    // Twice on the frame on purpose: under the bar it belongs to, and in the
    // line that says this is one of the two nobody has answered.
    await expect(canvas.getAllByText(new RegExp(product.checks.labels.digest)).length).toBeGreaterThan(1);
    await expect(canvas.getByRole('button', { name: operator.peers.approve })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/** Evidence older than the maximum age: the first check failed, and only it. */
export const StaleEvidence: Story = {
  args: { hostname: stalePeer.hostname, evidence: stalePeer, stage: 'evidence' },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/** The node is signing the approval into the organization's approvals. */
export const Approving: Story = {
  args: { hostname: fetchedPeer.hostname, evidence: fetchedPeer, stage: 'approving' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.peers.approving })).toBeDisabled();
  },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/** Nothing answered, so there is nothing to approve. */
export const Failed: Story = {
  args: { hostname: 'lab-e.conf-apps.superprotocol.dev', stage: 'failed' },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/** A viewer reads the approvals and is offered nothing to change. */
export const Viewer: Story = {
  args: { identity: viewer, stage: 'idle' },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.peers.fetch })).toBeNull();
    await expect(canvas.queryByRole('button', { name: operator.peers.revoke })).toBeNull();
    await expect(canvas.getByText(operator.peers.addNoteViewer)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame identity={viewer}>
      <PeersPage {...args} />
    </Frame>
  ),
};

export const Laptop1440: Story = {
  args: { hostname: fetchedPeer.hostname, evidence: fetchedPeer, stage: 'evidence' },
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <PeersPage {...args} />
    </Frame>
  ),
};
