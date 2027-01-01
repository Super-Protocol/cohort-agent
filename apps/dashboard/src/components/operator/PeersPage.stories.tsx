import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  approvedEvidence,
  approvedPeers,
  fetchedPeer,
  officer,
  operatorIdentity,
  staleAuthOfficer,
  stalePeer,
  trustGenerations,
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
 * The flow is a hostname, an inspection, and a decision. Two of the four checks
 * are answered by the inspection; the third is the decision the button underneath
 * takes; the fourth happens between two enclaves at the handshake and cannot
 * happen on a console at all. Neither of the last two is ever drawn green here.
 *
 * Every state below is a state the **node** can put this screen in, which is the
 * difference between these frames and SUP-1389's: the checks are its verdicts, the
 * refusals are its answers, and the reason under a red bar is its own sentence.
 */
const meta = {
  title: 'Operator console/Peers',
  component: PeersPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Approved',
        'Inspecting',
        'Inspected',
        'AlreadyApproved',
        'StaleEvidence',
        'RootNotPinned',
        'Approving',
        'Applied',
        'StaleGeneration',
        'StepUp',
        'Unreachable',
        'Revoking',
        'RevokingQuiet',
        'Importing',
        'Imported',
        'Laptop1440',
        'AsOperator',
        'AsViewer',
        'NoProvider',
        'Empty',
      ],
    },
    docs: {
      description: {
        component:
          'A peer may ask this organization something because an officer approved a version of it. This console cannot pin a cloud root — that happens outside, with the command-line tool, against a live control plane — so a host whose evidence chains to an unpinned root is not approvable and the screen says why.',
      },
    },
  },
  args: { identity: officer, approved: approvedPeers, generation: 3, history: trustGenerations },
} satisfies Meta<typeof PeersPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const frame = (args: React.ComponentProps<typeof PeersPage>) => (
  <Stage>
    <PeersPage {...args} />
  </Stage>
);

export const Approved: Story = {
  render: frame,
  play: async (context) => {
    await expect(context.canvas.getByText(operator.peers.title)).toBeInTheDocument();
    /* A peer whose every version an officer withdrew is still a row: the entry
       stays with nothing approved against it, which is what the next handshake is
       BLOCKED at the digest stage for (ADR-010 §4.2). */
    await expect(context.canvas.getByText(operator.peers.notApproved)).toBeInTheDocument();
    /* And the chain that produced all of it, from the node's own records. */
    await expect(context.canvas.getByText(operator.peers.historyTitle)).toBeInTheDocument();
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
export const Inspecting: Story = {
  args: { hostname: fetchedPeer.hostname, inspecting: true },
  render: frame,
};

/**
 * What came back, in the Session Room's own vocabulary.
 *
 * The same four checks, the same component, the same names — a person who learned
 * them watching a session should not meet four different words for them the first
 * time they approve somebody. The host is not a peer yet, so the form asks for the
 * two fields an `add` needs and the button adds and approves in one request.
 */
export const Inspected: Story = {
  args: { hostname: fetchedPeer.hostname, evidence: fetchedPeer, listingVersion: 'v0.2.1', apply: {} },
  render: frame,
  play: async (context) => {
    await expect(context.canvas.getByText(operator.peers.decidedLaterNote)).toBeInTheDocument();
    /* The two bars an inspection cannot fill say which is which, so the strip
       reads as "not yet" rather than "two of four failed" (review item 7). */
    await expect(context.canvas.getByText(operator.peers.decidedByYou)).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.peers.decidedLater)).toBeInTheDocument();
    /* And the pinned root is named, rather than a label over nothing (item 6). */
    await expect(context.canvas.getByText(fetchedPeer.rootName ?? '')).toBeInTheDocument();
    /* A host the trust in force does not name is added and approved in one
       change, so both fields of the `add` are on the frame. */
    await expect(context.canvas.getByText(operator.peers.addOrganization)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** A host this organization already approves: nothing to add, one version to approve. */
export const AlreadyApproved: Story = {
  args: { hostname: approvedEvidence.hostname, evidence: approvedEvidence, listingVersion: 'v0.2.1' },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.queryByText(operator.peers.addOrganization)).toBeNull();
    await expect(canvas.getByRole('button', { name: operator.peers.approve })).toBeInTheDocument();
  },
};

/**
 * Evidence older than the maximum age: the first check fails, and the node's own
 * sentence says so under the strip.
 *
 * Verbatim, because a red `Fresh proof` bar says which check failed and only the
 * node can say why — and why is the part whoever is reading can act on.
 */
export const StaleEvidence: Story = {
  args: { hostname: stalePeer.hostname, evidence: stalePeer },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.peers.checkRefused)).toBeInTheDocument();
    await expect(canvas.getByText(stalePeer.details.evidence ?? '')).toBeInTheDocument();
    // Nothing was observed, so there is nothing to approve.
    await expect(canvas.queryByRole('button', { name: operator.peers.approve })).toBeNull();
    /* And nothing is said about the root: the verification stopped at the first
       check, so this inspection established nothing about it. Drawing *chains to
       a root we have not pinned* here would send an officer to import a root for
       a cloud whose root is already pinned. */
    await expect(canvas.queryByText(operator.peers.rootMissing)).toBeNull();
    await expect(canvas.queryByText(operator.peers.rootPinned)).toBeNull();
  },
};

/**
 * A host on a cloud whose root nobody has pinned.
 *
 * Not approvable here, and the reason is on the frame: pinning a root verifies the
 * quote embedded in the root certificate against a live control plane, which
 * happens with the command-line tool. The import is beside it rather than a
 * prerequisite somebody discovers from a refusal.
 */
export const RootNotPinned: Story = {
  args: { hostname: unpinnedPeer.hostname, evidence: unpinnedPeer },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.peers.approve })).toBeNull();
    await expect(canvas.getByText(operator.peers.rootMissingNote)).toBeInTheDocument();
    await expect(canvas.getByText(operator.peers.importTitle)).toBeInTheDocument();
  },
};

export const Approving: Story = {
  args: {
    hostname: approvedEvidence.hostname,
    evidence: approvedEvidence,
    listingVersion: 'v0.2.1',
    apply: { stage: 'signing', reason: 'Laboratory A published the patched build' },
  },
  render: frame,
};

/** 200: the generation is on the state volume and the receipt is in the ledger. */
export const Applied: Story = {
  args: { apply: { stage: 'signed', generation: 4, receiptSpanId: '0c8714b5' }, evidence: approvedEvidence },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(fill(operator.settings.receipt, { span: '0c8714b5' }))).toBeInTheDocument();
  },
};

/**
 * 409: somebody else moved the generation while this approval was open.
 *
 * Nothing of this officer's was applied, and the next step is reading what is in
 * force rather than pressing the button again — the same sentence the boundary and
 * the settings screens use, because it is the same counter.
 */
export const StaleGeneration: Story = {
  args: {
    hostname: approvedEvidence.hostname,
    evidence: approvedEvidence,
    listingVersion: 'v0.2.1',
    apply: { stage: 'refused', refusal: { kind: 'stale' }, reason: 'the patched build' },
  },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleNote)).toBeInTheDocument();
  },
};

/**
 * An officer whose authentication has aged past the step-up.
 *
 * Asked **before** the draft rather than after it: the node re-checks `auth_time`
 * on every officer write, and letting somebody compose a whole approval and meet
 * the refusal at the end is choosing the worst place to ask (ADR-010 §6).
 *
 * What it does **not** take away is the inspection. `peers/inspect` is
 * `@RequiresRole('officer')` without `fresh`, because asking a host what it is
 * authorizes nothing — so the form stays and the writes go.
 */
export const StepUp: Story = {
  args: { identity: staleAuthOfficer },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.peers.fetch })).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.peers.revoke })).toBeNull();
    await expect(canvas.queryByRole('button', { name: operator.peers.importAction })).toBeNull();
  },
};

/** 422: the node refused the change and its own sentence is what says why. */
export const Unreachable: Story = {
  args: {
    hostname: approvedEvidence.hostname,
    evidence: approvedEvidence,
    listingVersion: 'v0.2.1',
    apply: {
      stage: 'refused',
      reason: 'the patched build',
      refusal: {
        kind: 'uncheckable',
        field: 'approve.cloudBuild',
        reason:
          'lab-a.conf-apps.superprotocol.dev is approved on cloud build api-6d36444 and this change approves a digest for api-7a1f003; a digest is only comparable on the build that collected it',
      },
    },
  },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('approve.cloudBuild')).toBeInTheDocument();
  },
};

/** Revoking is two steps, and the second one says what the first will do. */
export const Revoking: Story = {
  args: {
    revoking: { peer: approvedPeers[0], digest: approvedPeers[0].versions[0] ?? '' },
    revoke: { reason: 'the sponsor withdrew from the cohort' },
  },
  render: frame,
  play: async ({ canvas }) => {
    /* What it closes, counted, above what it means. */
    await expect(
      canvas.getByText(
        closesLine(approvedPeers[0]?.open, operator.peers.revokeCloses, operator.peers.revokeClosesNothing, {
          name: approvedPeers[0]?.name ?? '',
        }),
      ),
    ).toBeInTheDocument();
    await expect(canvas.getByText(operator.peers.revokeNote)).toBeInTheDocument();
  },
};

/** Revoking a version of a peer with nothing open: the count of none is a sentence. */
export const RevokingQuiet: Story = {
  args: {
    revoking: { peer: approvedPeers[1], digest: approvedPeers[1].versions[0] ?? '' },
    revoke: { reason: 'the first build was superseded' },
  },
  render: frame,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(fill(operator.peers.revokeClosesNothing, { name: approvedPeers[1]?.name ?? '' })),
    ).toBeInTheDocument();
  },
};

/**
 * The pinned-root document, chosen and summarised before it is signed for.
 *
 * Four fields of it are read in the browser so the officer can see what they
 * chose. Everything that decides whether it may be pinned is the node's — and the
 * line under the summary says which enclave verified the quote, which is the claim
 * this whole flow exists to keep honest.
 */
export const Importing: Story = {
  args: {
    importOpen: true,
    importFile: { name: 'swarm-ap-south-root.json', size: '4 kB' },
    importRoot: {
      name: 'CN=swarm-ap-south-root',
      cloud: 'swarm-ap-south',
      pinnedBy: 'privacy-officer@clinic.example',
      pinnedAt: '30 Dec 2026, 09:00 UTC',
    },
    importState: { reason: 'Laboratory E runs on swarm-ap-south' },
  },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.peers.importVerifiedBy)).toBeInTheDocument();
  },
};

/** Imported: a generation of the trust chain like any other, with its receipt. */
export const Imported: Story = {
  args: { importState: { stage: 'signed', generation: 4, receiptSpanId: '0c8714b6', cloud: 'swarm-ap-south' } },
  render: frame,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(fill(operator.peers.importDone, { generation: 4, cloud: 'swarm-ap-south' })),
    ).toBeInTheDocument();
  },
};

/** An operator reads the approvals and is offered none of the four actions. */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.peers.revoke })).toBeNull();
    await expect(canvas.queryByRole('button', { name: operator.peers.fetch })).toBeNull();
    await expect(canvas.getByText(/signed in as operator/)).toBeInTheDocument();
  },
};

export const AsViewer: Story = {
  args: { identity: viewer },
  render: frame,
};

/**
 * A deployment whose pack names no identity provider.
 *
 * It keeps no state for a change to be recorded in, so every control is gone and
 * the page says what such a deployment is — once, at the top (ADR-010 §7.4).
 */
export const NoProvider: Story = {
  args: { editable: false, history: [] },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.readOnlyTitle)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.peers.fetch })).toBeNull();
  },
};

/** Nobody is approved, so nobody may ask this organization anything. */
export const Empty: Story = {
  args: { approved: [], history: [], generation: 0 },
  render: frame,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.peers.empty)).toBeInTheDocument();
    await expect(canvas.getByText(operator.peers.historyEmpty)).toBeInTheDocument();
  },
};
