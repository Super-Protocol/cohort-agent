import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { officer, organization, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { OrganizationPage } from './OrganizationPage';

const HREFS = {
  home: '/',
  boundary: '/console',
  peers: '/console/peers',
  sources: '/console/sources',
  settings: '/console/settings',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/7 — Organization',
  component: OrganizationPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Settings', 'Viewer', 'Laptop1440'] },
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
        hrefs={HREFS}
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
