import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { deployment, officer, standardFacts, standardFactsNoModel, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { STANDARD_ORDER } from '../../lib/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { OverviewPage } from './OverviewPage';

const HREFS = {
  home: '/',
  overview: '/console/overview',
  boundary: '/console',
  versions: '/console/versions',
  peers: '/console/peers',
  sources: '/console/sources',
  settings: '/console/settings',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/0 — Overview and standards',
  component: OverviewPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Standards', 'NoModel', 'Loading', 'Viewer', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'The page a person lands on, and the one canonical place the standards live (Denis, 2026-12-31; shape fixed by the CTO). Every row is a fact the node serves about itself — library version, identifier, hash — with a link to the screen where that standard acts. A standard this deployment does not run says so and shows no version.',
      },
    },
  },
  args: { facts: standardFacts, deployment, evidenceDigest: clinic.evidenceDigest },
} satisfies Meta<typeof OverviewPage>;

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
        active="overview"
        hrefs={HREFS}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

/** All eight, in the order a person meets them in the product. */
export const Standards: Story = {
  play: async (context) => {
    const { canvas } = context;
    for (const id of STANDARD_ORDER) {
      const label = operator.standards.labels[id];
      await expect(canvas.getByRole('rowheader', { name: label })).toBeInTheDocument();
    }
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <OverviewPage {...args} />
    </Frame>
  ),
};

/**
 * A deployment whose pack names no model: the guardrails row has no fact, and
 * the table says so instead of showing a version this Pod does not run.
 */
export const NoModel: Story = {
  args: { facts: standardFactsNoModel },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.standards.unavailable)).toBeInTheDocument();
    await expect(canvas.queryByText(/NeMo Guardrails 0/)).toBeNull();
  },
  render: (args) => (
    <Frame>
      <OverviewPage {...args} />
    </Frame>
  ),
};

/** While the node is answering: what it is waiting for, and the shape of it. */
export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.loading.facts)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame>
      <OverviewPage {...args} />
    </Frame>
  ),
};

/** Every role reads every page; only the controls differ, and this page has none. */
export const Viewer: Story = {
  render: (args) => (
    <Frame identity={viewer}>
      <OverviewPage {...args} />
    </Frame>
  ),
};

export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <OverviewPage {...args} />
    </Frame>
  ),
};
