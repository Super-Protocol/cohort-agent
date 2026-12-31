import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  editableBy,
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
