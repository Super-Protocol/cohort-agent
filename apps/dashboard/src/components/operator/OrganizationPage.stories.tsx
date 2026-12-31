import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { consoleHrefs, officer, organization, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { OrganizationPage } from './OrganizationPage';

const meta = {
  title: 'Operator console/7 — Organization',
  component: OrganizationPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Settings',
        'ChangingName',
        'ChangingProvider',
        'Importing',
        'ImportRefused',
        'Imported',
        'Viewer',
        'Laptop1440',
      ],
    },
    docs: {
      description: {
        component:
          'Two things on this page are deliberately not editable: roles are granted in the identity provider, and the signing key cannot be exported, viewed or uploaded. Both say so on the frame rather than by being absent.',
      },
    },
  },
  args: { identity: officer, organization },
} satisfies Meta<typeof OrganizationPage>;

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
        active="settings"
        hrefs={consoleHrefs}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

export const Settings: Story = {
  play: async (context) => {
    const { canvas } = context;
    // The roles are shown and none of them is a control.
    await expect(
      canvas.getByText(operator.organization.peopleNote.replace('{provider}', organization.provider.name)),
    ).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.organization.rotate })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/** Renaming the organization: every receipt written after it carries the new name. */
export const ChangingName: Story = {
  args: { settingStage: 'name' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.organization.changeName)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/**
 * Changing the identity provider, which decides who may authorize anything here
 * at all — including the officer doing it, whose own sign-in stops working the
 * moment it is applied. The panel says so before the button.
 */
export const ChangingProvider: Story = {
  args: { settingStage: 'provider' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.organization.changeProvider)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/**
 * The recovery path: a node that restarted on an empty volume rebuilt from the
 * pack, and the applied history comes back from an export (ADR-010 §3.7).
 */
export const Importing: Story = {
  args: { importStage: 'verifying' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.organization.importVerifying })).toBeDisabled();
  },
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/**
 * An archive whose first version a different officer key signed.
 *
 * Changing officers is a re-signed pack, not an import, so the node keeps what
 * it has and says which of the two this was.
 */
export const ImportRefused: Story = {
  args: { importStage: 'refused' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.organization.importRefused)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/** It verified, link by link, and its newest version is applied here as a new one. */
export const Imported: Story = {
  args: { importStage: 'imported', importedVersion: 'v4' },
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

/** A viewer reads the settings; the key rotation is not drawn at all. */
export const Viewer: Story = {
  args: { identity: viewer },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.organization.rotate })).toBeNull();
    await expect(canvas.getByText(operator.organization.settingsNote)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame identity={viewer}>
      <OrganizationPage {...args} />
    </Frame>
  ),
};

export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <OrganizationPage {...args} />
    </Frame>
  ),
};
