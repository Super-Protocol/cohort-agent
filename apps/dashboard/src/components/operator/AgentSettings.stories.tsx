import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  agentSettings,
  editableBy,
  editableByWithoutSampling,
  noModelSettings,
  officer,
  operatorIdentity,
  staleAuthOfficer,
  staleAuthRefusal,
  uncheckableCloud,
  viewer,
} from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { AgentSettingsPage } from './AgentSettings';

/**
 * One page, two owners.
 *
 * ADR-010 §5.2 splits them and the split is the design: the endpoint the agent
 * calls is a trust decision and an officer's; what it samples with is an
 * operator's. A screen that drew them as one block of fields with one Apply
 * would hide the only thing about them worth knowing.
 *
 * **Every control below is drawn from `editableBy`**, which the node serves with
 * the settings document — not from a table this screen keeps. The stories are
 * where that is visible: `AsOperator` and `AsOfficer` differ by nothing but the
 * role on the identity, and `SectionNotEditable` differs by nothing but a row
 * missing from the served record.
 */
const meta = {
  title: 'Operator console/Agent settings',
  component: AgentSettingsPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'AsOfficer',
        'AsOperator',
        'AsViewer',
        'Drafted',
        'Applied',
        'StaleGeneration',
        'Uncheckable',
        'StaleAuth',
        'StepUp',
        'SectionNotEditable',
        'ReadOnlyDeployment',
        'NoModel',
      ],
    },
    docs: {
      description: {
        component:
          'The model credential is never shown, at any role, in any state — and since SUP-1405 not even whether one is set: the node serves no field for it, and a badge with nothing behind it on a screen about honesty is the one thing this surface may not do.',
      },
    },
  },
  args: { identity: officer, settings: agentSettings, editableBy },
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
    await expect(context.canvas.getByRole('button', { name: operator.sessions.saveSampling })).toBeInTheDocument();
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
    // Reading the endpoint is their job, so the fields are there and read-only.
    await expect(canvas.getByLabelText(operator.sessions.hostname)).toHaveAttribute('readonly');
  },
};

/** A viewer changes neither, and both sections say whose the control is. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText(operator.sessions.temperature)).toHaveAttribute('readonly');
    await expect(canvas.queryByRole('button', { name: operator.sessions.saveSampling })).toBeNull();
  },
};

/**
 * A draft, with what is applied beside the field that moved.
 *
 * The number is what is in the field and not a parsed one: `0.` on the way to
 * `0.7` is a draft that exists for a keystroke, and what refuses a value out of
 * range is the node, which is the only place a bound for these is written down.
 */
export const Drafted: Story = {
  args: {
    identity: operatorIdentity,
    samplingDraft: {
      ...(agentSettings.sampling ?? { temperature: '', topP: '', seed: '', maxOutputTokens: '' }),
      temperature: '0.7',
    },
    samplingState: { reason: 'the ethics board asked for less determinism' },
  },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.sessions.saveSampling })).toBeEnabled();
  },
};

/** 200: the generation is on the state volume and the receipt is in the ledger. */
export const Applied: Story = {
  args: {
    identity: operatorIdentity,
    samplingState: { stage: 'signed', generation: 5, receiptSpanId: '7a1c0e35b9d24f68' },
  },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/This change is receipt /)).toBeInTheDocument();
    await expect(canvas.getByText(operator.settings.receiptNote)).toBeInTheDocument();
  },
};

/**
 * 409 on a counter the whole organization shares.
 *
 * Somebody else applied something — a setting, a peer approval or the *boundary*,
 * which all move one generation counter (§3.3). Nothing of this person's was
 * applied, and the next step is to read what is in force rather than to retry.
 */
export const StaleGeneration: Story = {
  args: {
    identity: operatorIdentity,
    samplingDraft: {
      ...(agentSettings.sampling ?? { temperature: '', topP: '', seed: '', maxOutputTokens: '' }),
      seed: '11',
    },
    samplingState: { stage: 'refused', reason: 'a new seed', refusal: { kind: 'stale' } },
  },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleTitle)).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.settings.staleAction })).toBeInTheDocument();
  },
};

/** 422: the value is one the signed roots make uncheckable, with the node's own sentence. */
export const Uncheckable: Story = {
  args: {
    endpointDraft: {
      ...(agentSettings.endpoint ?? { hostname: '', cloud: '', cloudBuild: '', basePath: '', model: '' }),
      cloud: 'us-central',
    },
    endpointState: { stage: 'refused', reason: 'moving the router', refusal: uncheckableCloud },
  },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.uncheckableTitle)).toBeInTheDocument();
    // The field, as the node named it — not as this screen guessed it.
    await expect(canvas.getByText('model.cloud')).toBeInTheDocument();
  },
};

/**
 * 403 `stale-auth` — the refusal the step-up gate narrows and does not close.
 *
 * `whoami` is re-read every thirty seconds, so an officer whose `auth_time`
 * crosses ten minutes mid-draft can still press Apply inside that window. What
 * comes back is an **answer**: the node refused, nothing was applied and nothing
 * could have landed — so it is not *the node did not sign it*, and the next step
 * is the step-up rather than a re-read (CTO review of PR #110).
 */
export const StaleAuth: Story = {
  args: {
    endpointDraft: {
      ...(agentSettings.endpoint ?? { hostname: '', cloud: '', cloudBuild: '', basePath: '', model: '' }),
      model: 'qwen/qwen3-coder-next-2',
    },
    endpointState: { stage: 'refused', reason: 'the router serves a newer model', refusal: staleAuthRefusal },
  },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleAuthTitle)).toBeInTheDocument();
    // Never the sentence about an answer that may have landed: this one arrived.
    await expect(canvas.queryByText(operator.settings.failedNote)).toBeNull();
    // And the draft is still on the screen, to be applied again after the step-up.
    await expect(canvas.getByLabelText(operator.sessions.model)).toHaveValue('qwen/qwen3-coder-next-2');
  },
};

/**
 * The step-up, asked before the draft rather than after it (ADR-010 §6).
 *
 * The node re-checks `auth_time` on an officer apply, so a console that did not
 * ask first would let an officer compose a whole change and meet the refusal at
 * the one moment it costs the most.
 */
export const StepUp: Story = {
  args: { identity: staleAuthOfficer },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.session.stepUpTitle)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sessions.saveEndpoint })).toBeNull();
  },
};

/**
 * A section the served `editableBy` does not name at all.
 *
 * No control at any role, and the sentence names no role either — because there
 * is none to name. A screen with its own table could not reach this state, which
 * is exactly why the table is the node's.
 */
export const SectionNotEditable: Story = {
  args: { editableBy: editableByWithoutSampling },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.notEditable)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sessions.saveSampling })).toBeNull();
    // And the officer's own section is untouched by the other one's absence.
    await expect(canvas.getByRole('button', { name: operator.sessions.saveEndpoint })).toBeInTheDocument();
  },
};

/** `editable: false` — a pack with no identity provider applies nothing (§7.4). */
export const ReadOnlyDeployment: Story = {
  args: { editable: false },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.readOnlyTitle)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sessions.saveEndpoint })).toBeNull();
  },
};

/** A laboratory's pack: no model dependency, so neither half exists. */
export const NoModel: Story = {
  args: { settings: noModelSettings },
  render: (args) => (
    <Stage>
      <AgentSettingsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.noModel)).toBeInTheDocument();
    await expect(canvas.queryByLabelText(operator.sessions.temperature)).toBeNull();
  },
};
