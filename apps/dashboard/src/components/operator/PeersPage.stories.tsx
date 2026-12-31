import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, within } from 'storybook/test';
import { operator } from '../../copy/operator';
import { product } from '../../copy/product';
import {
  approvedPeers,
  consoleHrefs,
  fetchedPeer,
  impact,
  impactNone,
  officer,
  stalePeer,
  viewer,
} from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { fill } from '../../lib/product/compose';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { PeersPage } from './PeersPage';

const SCROLLS = ['main'];

const meta = {
  title: 'Operator console/3 — Peers',
  component: PeersPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Idle',
        'Fetching',
        'Evidence',
        'StaleEvidence',
        'Approving',
        'Revoking',
        'RevokingQuiet',
        'Failed',
        'Viewer',
        'Laptop1440',
      ],
    },
    docs: {
      description: {
        component:
          'Onboarding a peer by hand. The flow where only two of the four checks can be answered: approved version is the decision being taken, and whether both rules agree happens between two enclaves at the handshake. Neither is drawn as passed.',
      },
    },
  },
  args: { identity: officer, peers: approvedPeers, impact },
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
        hrefs={consoleHrefs}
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
    // The two grey bars say what they are waiting for, under the bar itself.
    await expect(canvas.getByText(operator.peers.barNotes.digest)).toBeInTheDocument();
    await expect(canvas.getByText(operator.peers.barNotes.boundary)).toBeInTheDocument();
    // Twice on the frame on purpose: under the bar it belongs to, and in the
    // line that says this is one of the two nobody has answered.
    await expect(canvas.getAllByText(new RegExp(product.checks.labels.digest)).length).toBeGreaterThan(1);
    // The consequence is the first line of the approval panel, with the counts.
    await expect(canvas.getByRole('button', { name: operator.peers.approveAction })).toBeEnabled();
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

/**
 * Revoking, as a page of its own (CTO review, 2026-12-31).
 *
 * It was a button in a table with a note under it, and it is the second most
 * consequential thing in this console: it closes what is open with that peer and
 * stops a run in flight. Same panel as an apply, consequence first, with the
 * node's counts.
 */
export const Revoking: Story = {
  args: { stage: 'revoking', revoking: approvedPeers[0], impact },
  play: async (context) => {
    const { canvas } = context;
    /* The table keeps its own `Revoke` per row, so the one that matters is
       named by the panel it is in. */
    const panel = within(
      canvas.getByRole('region', { name: fill(operator.peers.revokeTitle, { name: approvedPeers[0]?.name ?? '' }) }),
    );
    await expect(panel.getByRole('button', { name: operator.peers.revokeAction })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <PeersPage {...args} />
    </Frame>
  ),
};

/** The same page when nothing is open with that peer: a count of none is a sentence. */
export const RevokingQuiet: Story = {
  args: { stage: 'revoking', revoking: approvedPeers[0], impact: impactNone },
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
