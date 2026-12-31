import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  agentSettings,
  agentSettingsNoModel,
  consoleHrefs,
  officer,
  operatorIdentity,
  sessionParameters,
  viewer,
} from '../../fixtures/operator';
import { sessions } from '../../fixtures/product';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { ConsoleShell } from './ConsoleShell';
import { SessionsPage } from './SessionsPage';

const meta = {
  title: 'Operator console/5 — Sessions',
  component: SessionsPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: ['Start', 'Running', 'Finished', 'ChangingSampling', 'ChangingModel', 'NoModel', 'Viewer', 'Laptop1440'],
    },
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
        hrefs={consoleHrefs}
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

/**
 * It ended. Re-running is a **new** session with the same parameters — the old
 * one keeps its own receipts and its own id, which is what makes a bundle worth
 * verifying.
 */
export const Finished: Story = {
  args: { stage: 'finished', running: { when: '14:06 UTC' }, roomHref: '/' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByRole('button', { name: operator.sessions.rerun })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <SessionsPage {...args} />
    </Frame>
  ),
};

/**
 * The operator changes how the agent samples.
 *
 * ADR-010 §5.2 gives sampling to the operator and the model endpoint to the
 * officer, and both are signed state: so this is the same panel as a boundary
 * apply, with the same order — consequence, what changes, why, who it is
 * recorded as, one filled button.
 */
export const ChangingSampling: Story = {
  args: { settingStage: 'sampling' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.sessions.changeSampling)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame>
      <SessionsPage {...args} stage="start" />
    </Frame>
  ),
};

/**
 * The officer changes which model the agent may talk to at all — a trust
 * decision, so an operator does not get this control and is told whose it is.
 */
export const ChangingModel: Story = {
  args: { identity: officer, settingStage: 'model' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.sessions.changeModel)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
  render: (args) => (
    <Frame identity={officer}>
      <SessionsPage {...args} stage="start" />
    </Frame>
  ),
};

/** A laboratory: its pack names no model, so there are no rails to show. */
export const NoModel: Story = {
  args: { agent: agentSettingsNoModel },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.noRails)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame>
      <SessionsPage {...args} stage="start" />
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
