import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { agentSettings, officer, operatorIdentity, sessionParameters, viewer } from '../../fixtures/operator';
import { sessions } from '../../fixtures/product';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { SessionsPage } from './SessionsPage';

const HREFS = {
  home: '/',
  boundary: '/console',
  versions: '/console/versions',
  peers: '/console/peers',
  sources: '/console/sources',
  sessions: '/sessions',
  receipts: '/receipts',
};

const meta = {
  title: 'Operator console/5 — Sessions',
  component: SessionsPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Start', 'Running', 'Viewer', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'The operator’s half. Every option the form offers is one the applied boundary permits — a form that could build a question this organization forbids is a form whose purpose is to be refused. A peer nobody has approved is in the list and cannot be chosen.',
      },
    },
  },
  args: {
    identity: operatorIdentity,
    parameters: sessionParameters,
    agent: agentSettings,
    sessions,
    sessionHrefs: { [sessions[0]?.id ?? '']: '/' },
  },
} satisfies Meta<typeof SessionsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Frame({
  children,
  identity = operatorIdentity,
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
        active="sessions"
        hrefs={HREFS}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

export const Start: Story = {
  play: async (context) => {
    const { canvas } = context;
    // The peer with no approval is offered and cannot be chosen, with the reason
    // beside it rather than in a tooltip.
    const unapproved = canvas.getByRole('checkbox', { name: new RegExp(operator.peers.notApproved) });
    await expect(unapproved).toBeDisabled();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <SessionsPage {...args} stage="start" />
    </Frame>
  ),
};

/** A session is running. The Session Room is where it is watched, unchanged. */
export const Running: Story = {
  args: { stage: 'running', running: { when: '14:02 UTC' }, roomHref: '/' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByRole('link', { name: operator.sessions.open })).toHaveAttribute('href', '/');
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <SessionsPage {...args} />
    </Frame>
  ),
};

/** A viewer reads what happened and starts nothing. */
export const Viewer: Story = {
  args: { identity: viewer },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sessions.launch })).toBeNull();
    await expect(canvas.getByText(operator.sessions.startNoteViewer)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame identity={viewer}>
      <SessionsPage {...args} stage="start" />
    </Frame>
  ),
};

export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <SessionsPage {...args} stage="start" />
    </Frame>
  ),
};
