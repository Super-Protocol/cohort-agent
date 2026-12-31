import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { officer, operatorIdentity, organization, organizationUnpinned, viewer } from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { OrganizationPage } from './OrganizationPage';

/**
 * The organization itself, and the one paragraph an operator always asks for.
 *
 * *What survives a restart* is on the page rather than in a runbook, because an
 * answer somebody has to go and find is an answer they will assume. The people
 * list is informational and says so: authority comes from the role claim on the
 * token, and granting the officer role happens in the provider's own admin
 * console — which is a link out, not a form here.
 */
const meta = {
  title: 'Operator console/Organization',
  component: OrganizationPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: ['AsOfficer', 'Rotating', 'ProviderNotPinned', 'ImportRefused', 'Laptop1440', 'AsOperator', 'AsViewer'],
    },
    docs: {
      description: {
        component:
          'Name, identity provider, people, the organization signing key with its retired predecessors, the three exports and the import, and the recovery story. Every export is served by the node with the signatures that cover it; none of them is produced by this screen.',
      },
    },
  },
  args: { identity: officer, organization },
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
    await expect(context.canvas.getByText(operator.organization.recoveryNote)).toBeInTheDocument();
    await expect(context.canvas.getByRole('link', { name: /Manage roles in/ })).toHaveAttribute(
      'href',
      organization.provider.adminHref ?? '',
    );
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** Rotating is two steps, and the second says what stays valid afterwards. */
export const Rotating: Story = {
  args: { stage: 'rotating' },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.organization.rotateNote)).toBeInTheDocument();
  },
};

/**
 * The provider's own version is not pinned.
 *
 * The one claim on this screen that is not proven, and it says so in those words:
 * a verify run prints "identity provider: not attested" beside every change it
 * authorized.
 */
export const ProviderNotPinned: Story = {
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

/** An archive signed by keys this node does not know. */
export const ImportRefused: Story = {
  args: { stage: 'importRefused' },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/**
 * An operator reads all of it and exports the receipts, which is theirs
 * (ADR-010 §1.4). The state archive is not, and the sentence names the role.
 */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <Stage>
      <OrganizationPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.organization.exportReceipts })).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.organization.rotate })).toBeNull();
    await expect(
      canvas.getByText(/Exporting the state archive is an officer’s\. You are signed in as operator\./),
    ).toBeInTheDocument();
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
    await expect(canvas.queryByRole('button', { name: operator.organization.exportReceipts })).toBeNull();
  },
};
