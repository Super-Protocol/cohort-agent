import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  archiveAnotherOfficer,
  archiveTooLarge,
  archiveTooLargeForTheNode,
  editableBy,
  gatewayRefusal,
  officer,
  operatorIdentity,
  organization,
  organizationAnchored,
  organizationUnpinned,
  staleAuthOfficer,
  staleAuthRefusal,
  uncheckableIssuer,
  viewer,
} from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { OrganizationPage } from './OrganizationPage';

/**
 * The organization itself: who runs it, under which provider, with which key it
 * signs, what it exports, and what survives a restart.
 *
 * Three things on this screen are **reported and not decided here**, and each says
 * so in words rather than by being a disabled control: the officers list (authority
 * is the role claim on a verified token, granted in the provider's own admin
 * console), the approvals row (four-eyes is designed and deliberately not built —
 * ADR-010 Q20 — and a console with no row at all would let a reader conclude that
 * one officer is all this organization ever required), and what a key rotation
 * does and does not invalidate.
 *
 * The name and the export schedule share one Apply because they share one signed
 * **section**: `settings/<g>.json` is whole at every generation, and an Apply per
 * field would be promising a generation per field.
 */
const meta = {
  title: 'Operator console/Organization',
  component: OrganizationPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'AsOfficer',
        'Drafted',
        'Applied',
        'StaleGeneration',
        'Uncheckable',
        'StaleAuth',
        'Rotating',
        'Rotated',
        'ArchiveChosen',
        'Imported',
        'ImportAnotherOfficer',
        'ImportUnreadable',
        'StepUp',
        'AsOperator',
        'AsViewer',
        'ReadOnlyDeployment',
        'Anchored',
        'Unpinned',
      ],
    },
  },
  args: { identity: officer, organization, editableBy },
} satisfies Meta<typeof OrganizationPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AsOfficer: Story = {
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.organization.recoveryTitle)).toBeInTheDocument();
    // Four-eyes, said rather than omitted.
    await expect(context.canvas.getByText(operator.organization.approvalsOff)).toBeInTheDocument();
    // The officers list, labelled as informational in those words.
    await expect(context.canvas.getByText(operator.organization.officersNote)).toBeInTheDocument();
    /* Both downloads, and the file control: the node serves one export route and
       one import route, and an officer signed in inside ten minutes reaches all
       three (SUP-1429). */
    await expect(context.canvas.getByText(operator.organization.exportArchive)).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.organization.exportPrivate)).toBeInTheDocument();
    await expect(context.canvas.getByLabelText(operator.organization.importFile)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** The name and the schedule, drafted — one section, one Apply. */
export const Drafted: Story = {
  args: {
    nameDraft: 'Clinic of the North',
    scheduleDraft: { schedule: 'daily', includePrivate: true },
    organizationState: { reason: 'the trust was renamed' },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.organization.saveName })).toBeEnabled();
  },
};

export const Applied: Story = {
  args: { organizationState: { stage: 'signed', generation: 5, receiptSpanId: 'd41a9c07b3e5268f' } },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/This change is receipt /)).toBeInTheDocument();
  },
};

/**
 * 409 on the counter the whole organization shares.
 *
 * Somebody else applied something — a setting, a peer approval or the *boundary*,
 * which all move one generation counter (§3.3). Nothing of this officer's was
 * applied, and the next step is to read what is in force rather than to retry.
 */
export const StaleGeneration: Story = {
  args: {
    nameDraft: 'Clinic of the North',
    organizationState: { stage: 'refused', reason: 'the trust was renamed', refusal: { kind: 'stale' } },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleTitle)).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.settings.staleAction })).toBeInTheDocument();
  },
};

/**
 * 422 on the identity provider — this screen's own uncheckable field.
 *
 * It is the one apply that can take the organization's console away from it, so
 * the node checks the discovery document and its key set *before* anything is in
 * force and refuses with the field. The draft is kept: the officer is about to
 * fix a typo in an issuer, and the node's own sentence is what tells them which.
 */
export const Uncheckable: Story = {
  args: {
    providerDraft: {
      issuer: 'https://id.clinic.conf-apps.superprotocol.dev/realms/clnic',
      clientId: 'cohort-console',
      roleClaim: '/realm_access/roles',
    },
    providerState: { stage: 'refused', reason: 'moving the realm', refusal: uncheckableIssuer },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.uncheckableTitle)).toBeInTheDocument();
    // The field, as the node named it — not as this screen guessed it.
    await expect(canvas.getByText('identityProvider.issuer')).toBeInTheDocument();
  },
};

/**
 * 403 `stale-auth`: the node answered, and wants the officer to prove who they
 * are again before it signs (ADR-010 §6).
 *
 * Not *the node did not sign it*: that sentence would be false twice here, and
 * the next step it offers — reading what is in force — is the wrong one. Nothing
 * was applied, the draft is still on the screen, and the remedy is the step-up.
 */
export const StaleAuth: Story = {
  args: {
    nameDraft: 'Clinic of the North',
    organizationState: { stage: 'refused', reason: 'the trust was renamed', refusal: staleAuthRefusal },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleAuthTitle)).toBeInTheDocument();
    await expect(canvas.queryByText(operator.settings.failedNote)).toBeNull();
    // The draft it was refused about is still there to be applied again.
    await expect(canvas.getByLabelText(operator.organization.name)).toHaveValue('Clinic of the North');
  },
};

/** The rotation's two steps, with the reason the node records between them. */
export const Rotating: Story = {
  args: { stage: 'rotating', rotateReason: 'the quarterly rotation' },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.rotateTitle)).toBeInTheDocument();
    await expect(canvas.getByText(operator.organization.rotateKeeps)).toBeInTheDocument();
  },
};

/** The succession, named by both key ids and the generation it took. */
export const Rotated: Story = {
  args: {
    stage: 'rotated',
    rotated: {
      kid: '5f46a0c7e1b9d24f83500d7e2a91c3b8',
      previousKid: '0d7e2a91c3b85f46a0c7e1b9d24f8350',
      generation: 5,
    },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.rotateDone)).toBeInTheDocument();
  },
};

/**
 * An archive chosen and not yet sent.
 *
 * The file control is the one place on this surface where what the node will act
 * on is a byte string the browser holds: the name is echoed back so an officer
 * who picked the wrong export of two can see which one is about to go.
 */
export const ArchiveChosen: Story = {
  args: { importFile: { name: 'cohort-agent-archive-2026-12-31.json', size: '1.1 MB' } },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/cohort-agent-archive-2026-12-31\.json/)).toBeInTheDocument();
    // The size beside the name, which is what a refusal for size is read against.
    await expect(canvas.getByText(/1\.1 MB/)).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.organization.importAction })).toBeEnabled();
  },
};

/**
 * 200: both chains are on the state volume and the receipt is in the ledger.
 *
 * The generation, the deployment it came from and the generation it stopped at —
 * the three numbers an officer lines their own history up against — and the
 * receipt the `set.imported` record is findable by.
 */
export const Imported: Story = {
  args: {
    importState: {
      stage: 'imported',
      imported: {
        generation: 5,
        source: 'clinic.conf-apps.superprotocol.dev',
        sourceGeneration: 4,
        receiptSpanId: 'a91c3b85f46a0c7e',
      },
    },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.importDoneTitle)).toBeInTheDocument();
    await expect(canvas.getByText(/This change is receipt /)).toBeInTheDocument();
  },
};

/**
 * 422 `field: officer` — the refusal this route exists to be readable about.
 *
 * An archive whose generation 0 another officer signed is refused by design: the
 * import is anchored on the officer key of the pack **this** node runs with, so
 * the widest thing it can do is restore what this organization's own officer
 * signature already covers. The node's sentence is rendered verbatim, because
 * *it does not import* is useless beside it.
 */
export const ImportAnotherOfficer: Story = {
  args: {
    importFile: { name: 'somebody-elses-archive.json', size: '204 kB' },
    importState: { stage: 'refused', refusal: archiveAnotherOfficer },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.uncheckableTitle)).toBeInTheDocument();
    // The field, as the node named it — not as this screen guessed it.
    await expect(canvas.getByText('officer')).toBeInTheDocument();
  },
};

/**
 * 413 — the archive was refused for its size, in front of the node (SUP-1446).
 *
 * The refusal that made this issue: Laboratory A's archive crossed nginx's 1 MB
 * default after six applied generations, and the ingress answered an HTML page
 * this surface has no schema for. Nothing was parsed, nothing was applied, and
 * the generation in force never moved — so the panel offers no re-read and no
 * sign-in, and the size beside the file name is the number an officer takes to
 * the operator who can raise the cap.
 */
export const ImportTooLarge: Story = {
  args: {
    importFile: { name: 'cohort-agent-archive-lab-a.json', size: '1.1 MB' },
    importState: { stage: 'refused', refusal: archiveTooLarge },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.tooLargeTitle)).toBeInTheDocument();
    await expect(canvas.getByText(/1\.1 MB/)).toBeInTheDocument();
    /* Not the panel that says the node may have signed it and offers the
       re-read: nothing reached the node, and the generation never moved. */
    await expect(canvas.queryByText(operator.settings.failedTitle)).toBeNull();
    await expect(canvas.queryByRole('button', { name: operator.settings.staleAction })).toBeNull();
  },
};

/**
 * The same refusal, with the node's own sentence on it (SUP-1446).
 *
 * An archive above the node's `JSON_BODY_LIMIT` is refused by its body parser
 * before a line of the import runs. The sentence is what tells the two refusals
 * apart on screen: one for size that carries the node's words came from the node,
 * and one that carries none came from a hop in front of it.
 */
export const ImportTooLargeForTheNode: Story = {
  args: {
    importFile: { name: 'cohort-agent-archive-lab-a.json', size: '21.4 MB' },
    importState: { stage: 'refused', refusal: archiveTooLargeForTheNode },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.tooLargeTitle)).toBeInTheDocument();
    await expect(canvas.getByText('request entity too large')).toBeInTheDocument();
  },
};

/**
 * 502 — something in front of the node answered for it (SUP-1446).
 *
 * The other half of *the answer was not the node's*: a gateway, a proxy or a
 * balancer answering with a page of its own. `failed` is still the right state —
 * over a 502 the import may have landed and the re-read is what says which — and
 * the status code is the line that stops an operator looking at a node that was
 * never asked.
 */
export const ImportGatewayRefused: Story = {
  args: {
    importFile: { name: 'cohort-agent-archive-lab-a.json', size: '1.1 MB' },
    importState: { stage: 'refused', refusal: gatewayRefusal },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.failedTitle)).toBeInTheDocument();
    await expect(canvas.getByText(/answered 502 with a page of its own/)).toBeInTheDocument();
  },
};

/**
 * A file this console could not read, which is **not** the node's refusal.
 *
 * Nothing was sent. The uncheckable panel ends on *"this is the node's own
 * answer"*, and showing a local parse failure through it would attribute a
 * sentence to a node that was never asked.
 */
export const ImportUnreadable: Story = {
  args: {
    importFile: { name: 'receipts.zip', size: '12 kB' },
    importState: { stage: 'unreadable', unreadable: 'Unexpected token \'P\', "PK..." is not valid JSON' },
  },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.importUnreadableTitle)).toBeInTheDocument();
    await expect(canvas.queryByText(operator.settings.uncheckableTitle)).toBeNull();
  },
};

/** An officer whose authentication is older than the ten minutes the node wants. */
export const StepUp: Story = {
  args: { identity: staleAuthOfficer },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText(operator.session.stepUpTitle)[0]).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.organization.saveName })).toBeNull();
    /* The published archive is still there, because an export authorizes nothing
       and the node puts no step-up in front of it. The private store and the
       import are gated, and each says why before the provider round-trip rather
       than after it (SUP-1429). */
    await expect(canvas.getByRole('button', { name: operator.organization.exportArchiveAction })).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.organization.exportPrivateAction })).toBeNull();
    await expect(canvas.getByText(operator.organization.exportPrivateStepUp)).toBeInTheDocument();
    await expect(canvas.getByText(operator.organization.importStepUp)).toBeInTheDocument();
    await expect(canvas.queryByLabelText(operator.organization.importFile)).toBeNull();
  },
};

/** An operator reads everything here and changes none of it. */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.organization.saveName })).toBeNull();
    await expect(canvas.queryByRole('button', { name: operator.organization.rotate })).toBeNull();
    await expect(canvas.getByText(/Rotating the signing key is an officer/)).toBeInTheDocument();
    // The archive is an officer's at both halves, and an operator is told so.
    await expect(canvas.queryByRole('button', { name: operator.organization.exportArchiveAction })).toBeNull();
    await expect(canvas.queryByLabelText(operator.organization.importFile)).toBeNull();
    await expect(canvas.getByText(/Downloading the archive is an officer/)).toBeInTheDocument();
    await expect(canvas.getByText(/Importing an archive is an officer/)).toBeInTheDocument();
  },
};

export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText(operator.organization.name)).toHaveAttribute('readonly');
  },
};

/** `editable: false` — a pack with no identity provider applies nothing. */
export const ReadOnlyDeployment: Story = {
  args: { editable: false },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.readOnlyTitle)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.organization.rotate })).toBeNull();
    /* No archive card at all: this deployment's pack names no identity provider,
       so the node answers both routes 404 and there is nothing to take or to
       bring back. A card with two dead downloads is what SUP-1344 removed. */
    await expect(canvas.queryByText(operator.organization.exportsNote)).toBeNull();
  },
};

/**
 * The organization this node started with.
 *
 * No succession behind the key, so no date beside it — the pack anchored it and
 * nobody rotated into it, and a date there would be dating a succession that
 * never happened. And no officer has authorized a change yet, which is what a
 * pack written before anybody signed in actually looks like.
 */
export const Anchored: Story = {
  args: { organization: organizationAnchored },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.keyAnchored)).toBeInTheDocument();
    await expect(canvas.getByText(operator.organization.officersEmpty)).toBeInTheDocument();
  },
};

/** The one claim on this screen that is not proven: an unpinned provider. */
export const Unpinned: Story = {
  args: { organization: organizationUnpinned },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.idpUnpinnedNote)).toBeInTheDocument();
  },
};
