import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { officer, versions, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { VersionsPage } from './VersionsPage';

const HREFS = {
  home: '/',
  boundary: '/console',
  versions: '/console/versions',
  peers: '/console/peers',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/4 — Change history',
  component: VersionsPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Versions', 'Viewer', 'Empty', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'Every version this node has served, append-only. Rolling back is applying an earlier sentence again — a new version, a new signature, a new receipt — and the table never loses a row.',
      },
    },
  },
  args: {
    identity: officer,
    versions,
    receiptHrefs: Object.fromEntries(versions.map((version) => [version.receiptId ?? '', '/receipts'])),
  },
} satisfies Meta<typeof VersionsPage>;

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
        active="versions"
        hrefs={HREFS}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

export const Versions: Story = {
  play: async (context) => {
    const { canvas } = context;
    // The version the node is running says so, and it is the one row with no
    // "apply this again": you cannot roll back to where you are.
    await expect(canvas.getByText(operator.versions.current)).toBeInTheDocument();
    await expect(canvas.getAllByRole('button', { name: operator.versions.rollback })).toHaveLength(versions.length - 1);
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <VersionsPage {...args} />
    </Frame>
  ),
};

/** A viewer reads the history and is offered no way to apply any of it. */
export const Viewer: Story = {
  args: { identity: viewer },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.versions.rollback })).toBeNull();
  },
  render: (args) => (
    <Frame identity={viewer}>
      <VersionsPage {...args} />
    </Frame>
  ),
};

/** A node running the set it was deployed with has nothing here yet. */
export const Empty: Story = {
  args: { versions: [] },
  render: (args) => (
    <Frame>
      <VersionsPage {...args} />
    </Frame>
  ),
};

export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <VersionsPage {...args} />
    </Frame>
  ),
};
