import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  approvedPeers,
  fetchedPeer,
  officer,
  operatorIdentity,
  stalePeer,
  unpinnedPeer,
  viewer,
} from '../../fixtures/operator';
import { closesLine } from '../../lib/operator';
import { fill } from '../../lib/product/compose';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { PeersPage } from './PeersPage';

/**
 * What this organization has approved — applied, not proposed.
 *
 * The flow is a hostname, a fetch, and a decision. Two of the four checks are
 * answered by the fetch; the third is the decision the button underneath takes;
 * the fourth happens between two enclaves at the handshake and cannot happen on a
 * console at all. Neither of the last two is ever drawn green here.
 */
const meta = {
  title: 'Operator console/Peers',
  component: PeersPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Approved',
        'Fetching',
        'Fetched',
        'StaleEvidence',
        'RootNotPinned',
        'Approving',
        'FetchFailed',
        'Revoking',
        'Importing',
        'Laptop1440',
        'AsOperator',
        'AsViewer',
        'Empty',
      ],
    },
    docs: {
      description: {
        component:
          'A peer may ask this organization something because an officer approved a version of it. This console cannot pin a cloud root — that happens outside, with the command-line tool — so a host whose evidence chains to an unpinned root is not approvable and the screen says why.',
      },
    },
  },
  args: { identity: officer, approved: approvedPeers },
} satisfies Meta<typeof PeersPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Approved: Story = {
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.peers.title)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <PeersPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/** The node is asking the host for its evidence. Nothing is approved by asking. */
export const Fetching: Story = {
  args: { stage: 'fetching', hostname: fetchedPeer.hostname },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

/**
 * What came back, in the Session Room's own vocabulary.
 *
 * The same four checks, the same component, the same names — a person who learned
 * them watching a session should not meet four different words for them the first
 * time they approve somebody.
 */
export const Fetched: Story = {
  args: { stage: 'fetched', evidence: fetchedPeer, hostname: fetchedPeer.hostname },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.peers.decidedLaterNote)).toBeInTheDocument();
    /* The two bars a fetch cannot fill say which is which, so the strip reads
       as "not yet" rather than "two of four failed" (review item 7). */
    await expect(context.canvas.getByText(operator.peers.decidedByYou)).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.peers.decidedLater)).toBeInTheDocument();
    /* And the pinned root is named, rather than a label over nothing (item 6). */
    await expect(context.canvas.getByText(fetchedPeer.rootName ?? '')).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** Evidence older than the maximum age: the first check fails, and that is all. */
export const StaleEvidence: Story = {
  args: { stage: 'fetched', evidence: stalePeer, hostname: stalePeer.hostname },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

/**
 * A host on a cloud whose root nobody has pinned.
 *
 * Not approvable here, and the reason is on the frame: pinning a root is a
 * decision taken outside with the command-line tool, with the collateral cached
 * at pin time, and it arrives here as a document the officer signed. The import
 * is beside it rather than a prerequisite somebody discovers from a refusal.
 */
export const RootNotPinned: Story = {
  args: { stage: 'fetched', evidence: unpinnedPeer, hostname: unpinnedPeer.hostname },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.peers.approve })).toBeNull();
    await expect(canvas.getByText(operator.peers.rootMissingNote)).toBeInTheDocument();
  },
};

export const Approving: Story = {
  args: { stage: 'approving', evidence: fetchedPeer, hostname: fetchedPeer.hostname },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

export const FetchFailed: Story = {
  args: { stage: 'fetchFailed', hostname: 'lab-f.conf-apps.superprotocol.dev' },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

/** Revoking is two steps, and the second one says what the first will do. */
export const Revoking: Story = {
  args: { stage: 'revoking', revoking: approvedPeers[1] },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    /* What it closes, counted, above what it means. */
    await expect(
      canvas.getByText(
        closesLine(approvedPeers[1]?.open, operator.peers.revokeCloses, operator.peers.revokeClosesNothing, {
          name: approvedPeers[1]?.name ?? '',
        }),
      ),
    ).toBeInTheDocument();
    await expect(canvas.getByText(operator.peers.revokeNote)).toBeInTheDocument();
  },
};

/** Revoking a peer with nothing open: the count of none is a sentence. */
export const RevokingQuiet: Story = {
  args: { stage: 'revoking', revoking: approvedPeers[2] },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(fill(operator.peers.revokeClosesNothing, { name: approvedPeers[2]?.name ?? '' })),
    ).toBeInTheDocument();
  },
};

export const Importing: Story = {
  args: { stage: 'importing' },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

/** An operator reads the approvals and is offered none of the three actions. */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.peers.revoke })).toBeNull();
    await expect(canvas.getByText(/signed in as operator/)).toBeInTheDocument();
  },
};

export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};

/** Nobody is approved, so nobody may ask this organization anything. */
export const Empty: Story = {
  args: { approved: [] },
  render: (args) => (
    <Stage>
      <PeersPage {...args} />
    </Stage>
  ),
};
