import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { boundSource, operatorIdentity, unreachableSource, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { SourcesPage } from './SourcesPage';

const HREFS = {
  home: '/',
  boundary: '/console',
  peers: '/console/peers',
  sources: '/console/sources',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/6 — Data sources',
  component: SourcesPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Bound', 'Unreachable', 'Real', 'Unbound', 'Viewer'] },
    docs: {
      description: {
        component:
          'Where the records come from, and the one switch that makes this product stop being a demonstration. Switching to real records changes nothing about what may leave and everything about what a refusal is worth; the panel says both halves in the same breath.',
      },
    },
  },
  args: { identity: operatorIdentity, source: boundSource },
} satisfies Meta<typeof SourcesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Frame({
  children,
  identity = operatorIdentity,
  width,
  height,
}: {
  children: React.ReactNode;
  identity?: typeof operatorIdentity;
  width?: number;
  height?: number;
}) {
  return (
    <Stage width={width} height={height}>
      <ConsoleShell
        identity={identity}
        organizationName={clinic.name}
        evidenceDigest={clinic.evidenceDigest}
        active="sources"
        hrefs={HREFS}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

export const Bound: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame>
      <SourcesPage {...args} />
    </Frame>
  ),
};

/** The source stopped answering. The agent can answer nothing meanwhile. */
export const Unreachable: Story = {
  args: { source: unreachableSource },
  render: (args) => (
    <Frame>
      <SourcesPage {...args} />
    </Frame>
  ),
};

/** Real records: the loudest state this screen has, and no offer to go back. */
export const Real: Story = {
  args: { source: { ...boundSource, synthetic: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sources.real)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sources.switchToReal })).toBeNull();
  },
  render: (args) => (
    <Frame>
      <SourcesPage {...args} />
    </Frame>
  ),
};

/** Nothing bound: a node that can answer nothing says so and fills in nothing. */
export const Unbound: Story = {
  args: { source: undefined },
  render: (args) => (
    <Frame>
      <SourcesPage {...args} />
    </Frame>
  ),
};

/** A viewer reads the binding and changes none of it. */
export const Viewer: Story = {
  args: { identity: viewer },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sources.switchToReal })).toBeNull();
    await expect(canvas.getByText(operator.sources.bindNoteViewer)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame identity={viewer}>
      <SourcesPage {...args} />
    </Frame>
  ),
};
