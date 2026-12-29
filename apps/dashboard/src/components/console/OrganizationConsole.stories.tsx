import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { boundarySlots, cedarSource, requesterPeer } from '../../fixtures/product';
import { admittedPeer, blockedPeer, clinic, declinedPeer, longTextClinic } from '../../fixtures/session';
import { OrganizationConsole } from './OrganizationConsole';

const REQUESTS: Record<string, string> = {
  Pharma: 'Cohort count, range, groups of 10',
  'Lab A': 'Sealed overlap count, groups of 10',
  'Lab B': 'Counter-proposal: groups of 50',
  'Lab C': 'Handshake, stopped at the version check',
};

function Stage({
  children,
  width = 1920,
  height = 1080,
}: {
  children: React.ReactNode;
  width?: number;
  height?: number;
}) {
  return (
    <div style={{ width, height }} className="overflow-hidden rounded-xl border border-border">
      {children}
    </div>
  );
}

const meta = {
  title: 'Console/Organization console',
  component: OrganizationConsole,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Boundary', 'Laptop1440', 'LongText'] },
    docs: {
      description: {
        component:
          'The screen an organization’s own people live in. It answers one question — what may our agent do, and with whom — and the boundary page answers it twice over: once as a sentence anybody can read, once as the signed Cedar beside it.',
      },
    },
  },
  args: {
    organization: clinic,
    slots: boundarySlots,
    source: cedarSource,
    peers: [requesterPeer, admittedPeer, declinedPeer, blockedPeer],
    requests: REQUESTS,
  },
} satisfies Meta<typeof OrganizationConsole>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Boundary: Story = {
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/** The longest organization name and officer title that have to fit. */
export const LongText: Story = {
  args: { organization: longTextClinic },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};
