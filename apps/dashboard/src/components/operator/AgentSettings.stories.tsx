import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { agentSettings, officer, operatorIdentity, viewer } from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { AgentSettingsPage } from './AgentSettings';

/**
 * One card, two owners.
 *
 * ADR-010 §5.2 splits them and the split is the design: the endpoint the agent
 * calls is a trust decision and an officer's; what it samples with is an
 * operator's. A screen that drew them as one block of fields with one Save button
 * would hide the only thing about them worth knowing.
 */
const meta = {
  title: 'Operator console/Agent settings',
  component: AgentSettingsPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['AsOfficer', 'AsOperator', 'AsViewer', 'NoCredential'] },
    docs: {
      description: {
        component:
          'The model credential is set or not set, never its value, at any role, in any state. A console that could reveal it would make "inside the perimeter" a figure of speech.',
      },
    },
  },
  args: { identity: officer, settings: agentSettings },
} satisfies Meta<typeof AgentSettingsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AsOfficer: Story = {
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByRole('button', { name: operator.sessions.saveEndpoint })).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** An operator reads the endpoint and changes the sampling. */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sessions.saveEndpoint })).toBeNull();
    await expect(canvas.getByRole('button', { name: operator.sessions.saveSampling })).toBeInTheDocument();
  },
};

/** A viewer changes neither, and the fields say so by being read-only. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText(operator.sessions.temperature)).toHaveAttribute('readonly');
  },
};

/** No credential set, which is a state a fresh deployment is actually in. */
export const NoCredential: Story = {
  args: { settings: { ...agentSettings, apiKeySet: false } },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
};
