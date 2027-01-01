import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { officer, operatorIdentity, sessionTemplate, viewer } from '../../fixtures/operator';
import { sessions } from '../../fixtures/product';
import { fill } from '../../lib/product/compose';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { SessionsPage } from './SessionsPage';

/**
 * Starting something, which is the operator's half of the product.
 *
 * The list is the read-only console's own table and is not redrawn: a session row
 * is a session row, and the only thing this release changes about it is that
 * there are now many of them — which is a story rather than a design. What is new
 * is above it.
 */
const MANY = Array.from({ length: 14 }, (_, index) => {
  const base = sessions[index % sessions.length];
  if (base === undefined) throw new Error('no session fixtures');
  return { ...base, id: `s-${String(index + 1).padStart(4, '0')}` };
});

const meta = {
  title: 'Operator console/Sessions',
  component: SessionsPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'List',
        'NoBrief',
        'NoBriefAsViewer',
        'Template',
        'TemplateIncomplete',
        'Starting',
        'Running',
        'NotStoppable',
        'Stopping',
        'StoppingNoLongerStoppable',
        'Refused',
        'RerunDeclined',
        'Rerunning',
        'Many',
        'Laptop1440',
        'AsViewer',
        'AsViewerRunning',
        'Empty',
      ],
    },
    docs: {
      description: {
        component:
          'Every option the template offers is one the applied boundary permits and the passport scope bounds. A form that offered a value outside them would be a form whose submit is a 422, and the person filling it in would learn their own organization’s rule by being refused by it.',
      },
    },
  },
  args: { identity: operatorIdentity, sessions, template: sessionTemplate, boundaryHref: '/console' },
} satisfies Meta<typeof SessionsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/**
 * A node whose pack carries no study brief (SUP-1454).
 *
 * Every laboratory of a cohort is in this state: a published vocabulary, and no
 * question of its own to spend it on. The screen used to offer *Start a session*
 * here, and the form behind it drew an empty *What to ask about* over a *Start
 * the session* that nothing could enable — the sentence under it telling the
 * operator to choose a criterion the fieldset never offered. There is no start
 * and no form; the screen says which deployment this is.
 */
export const NoBrief: Story = {
  args: { brief: false },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.queryByRole('button', { name: operator.sessions.start })).toBeNull();
    await expect(canvas.getByText(operator.sessions.noBriefNote)).toBeInTheDocument();
    // The list is the half of this screen such a deployment does have: it answers
    // the sessions its peers start, and every one of them is a row here.
    await expect(canvas.getByRole('heading', { name: operator.sessions.title, level: 1 })).toBeInTheDocument();
    // And nothing to run again: a deployment with no question to ask has none to
    // ask a second time.
    await expect(canvas.queryByText(operator.sessions.rerunNote)).toBeNull();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/**
 * The same node, read by somebody who may not start a session anywhere.
 *
 * One absent control, so one sentence — the deployment's own, which is the
 * stronger of the two: a laboratory's viewer is not short of a permission to
 * start the question this organization does not ask. The same rule the running
 * card follows for a session that cannot be stopped.
 */
export const NoBriefAsViewer: Story = {
  args: { brief: false, identity: viewer },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.noBriefNote)).toBeInTheDocument();
    await expect(canvas.queryByText(fill(operator.sessions.startNote, { role: 'viewer' }))).toBeNull();
  },
};

/** The four questions, each with the bound it has, on the label beside it. */
export const Template: Story = {
  args: { stage: 'template' },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(/The passport allows 10 to 50/)).toBeInTheDocument();
    /* A class the signed entity set does not declare cannot be asked about,
       whatever the form looks like. */
    await expect(context.canvas.getByRole('checkbox', { name: /medication/ })).toBeDisabled();
    /* Nor can a criterion the published vocabulary does not name, and the members
       of one it does are a choice among its own closed domain. */
    await expect(context.canvas.getByRole('checkbox', { name: /enrolment\.window/ })).toBeDisabled();
    await expect(context.canvas.getByRole('checkbox', { name: /^45-54$/ })).toBeChecked();
    await expect(context.canvas.getByRole('checkbox', { name: /^35-44$/ })).not.toBeChecked();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** Nothing chosen to ask: what the node's own `min(1)` would refuse, said first. */
export const TemplateIncomplete: Story = {
  args: {
    stage: 'template',
    template: {
      ...sessionTemplate,
      peers: sessionTemplate.peers.map((peer) => ({ ...peer, selected: false })),
    },
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.missing.peers ?? '')).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.launch })).toBeDisabled();
  },
};

export const Starting: Story = {
  args: { stage: 'starting' },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
};

/**
 * A session is running, which is a fact about the node and not a stage of this
 * screen: the card is drawn beside the list and the start stays on the head, so
 * a reload does not lose sight of it (SUP-1420).
 */
export const Running: Story = {
  args: {
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true, open: { agreements: 2, gateSessions: 1 } },
    started: { id: 's-0042', asking: ['Lab A', 'Lab B'] },
    roomHref: '/',
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    // The id the node minted and whom it is asking, which is the whole of what a
    // 202 says: the act it opened is still running.
    await expect(canvas.getByText(/s-0042/)).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.stop })).toBeInTheDocument();
    // And the start is still on the head: a session that is running does not take
    // the next question away.
    await expect(canvas.getByRole('button', { name: operator.sessions.start })).toBeInTheDocument();
  },
};

/**
 * The session this deployment falls back to, which cannot end (ADR-010 §5.1).
 *
 * No control and a sentence where it would have been — never a disabled button
 * with a `title`, which is a reason that does not exist in a recording.
 */
export const NotStoppable: Story = {
  args: {
    running: { id: 's-cohort', startedAt: '09:14 UTC', stoppable: false },
    roomHref: '/',
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sessions.stop })).toBeNull();
    await expect(canvas.getByText(operator.sessions.notStoppable)).toBeInTheDocument();
  },
};

/** Stopping is two steps, and the second one says what it leaves behind. */
export const Stopping: Story = {
  args: {
    stage: 'stopping',
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true, open: { agreements: 2, gateSessions: 1 } },
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.stopNote)).toBeInTheDocument();
    // Counted by the store the stop will empty, and read before the explanation.
    await expect(canvas.getByText('This closes 2 agreements and stops 1 run half-way.')).toBeInTheDocument();
  },
};

/**
 * The session stopped being stoppable under an open confirmation (SUP-1443).
 *
 * A second tab, or the second operator this card exists for: the list is polled,
 * so `stoppable` can go false while somebody is reading the sentence about what
 * the stop closes. The confirmation stays — *Let it run* is the only way back to
 * the page from this stage, and taking it away leaves a screen with no running
 * card, no start and nothing to cancel with, which is the state only a reload
 * recovered from (CTO review of PR #132). What the node would answer such a stop
 * is a 409, drawn as the state it is.
 */
export const StoppingNoLongerStoppable: Story = {
  args: {
    stage: 'stopping',
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: false, open: { agreements: 2, gateSessions: 1 } },
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { name: operator.sessions.stopTitle })).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.stopCancel })).toBeInTheDocument();
  },
};

/**
 * A parameter the signed set makes uncheckable: the node's own sentence and the
 * field it is on, with the question still on screen.
 */
export const Refused: Story = {
  args: {
    stage: 'template',
    refusal: {
      kind: 'uncheckable',
      field: 'parameters.attributeClasses',
      reason: '"medication" is not an attribute class this organization’s signed entity set declares',
    },
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/**
 * A re-run the node declined, which is the most ordinary refusal this screen has.
 *
 * A node runs one act at a time, so *Ask the same question again* pressed while
 * the first one is still in flight is answered `already-running` — and a re-run
 * has **no draft behind it**, because it asks the parameters this screen already
 * asked with. The screen it lands on therefore has to be the page and not the
 * form: sending it to the form left no form (there is no draft), no running card
 * and no start, and only a browser reload recovered it (CTO review of PR #132).
 *
 * What the story pins is that the page is still a page: the node's own sentence,
 * and every control that was there before it.
 */
export const RerunDeclined: Story = {
  args: {
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true, open: { agreements: 2, gateSessions: 1 } },
    refusal: {
      kind: 'state',
      reason:
        'This node is already running an act, and it runs one at a time. The session on this list is the one it is running; start another once it has finished.',
    },
    onRerun: () => {},
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.settings.stateTitle, { exact: true })).toBeInTheDocument();
    await expect(canvas.getByText(/already running an act/)).toBeInTheDocument();
    // The three controls a refused re-run used to take away with it.
    await expect(canvas.getByRole('button', { name: operator.sessions.start })).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.stop })).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.rerunAction })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** While the node is answering it: the control says so, and refuses a second press. */
export const Rerunning: Story = {
  args: {
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true },
    rerunning: true,
    onRerun: () => {},
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.sessions.launching })).toBeDisabled();
  },
};

/** Many sessions, which is what the list stops being one row of. */
export const Many: Story = {
  args: { sessions: MANY },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

export const Laptop1440: Story = {
  args: { stage: 'template' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/** A viewer reads the list and is offered no start. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sessions.start })).toBeNull();
  },
};

/**
 * A viewer, with a session running in front of them (SUP-1443).
 *
 * The card is a fact about the node and every role reads it — the session is
 * running whoever is looking, and the room it opens is a read. The **stop** is
 * not: `POST /internal/console/sessions/<id>/stop` is the same `sessions.run`
 * the start is, and this screen drew the button to a viewer anyway, gated on the
 * session's `stoppable` alone. It did nothing and the node answered the same
 * request 403 — the one control on this console that was both.
 */
export const AsViewerRunning: Story = {
  args: {
    identity: viewer,
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true, open: { agreements: 2, gateSessions: 1 } },
    roomHref: '/',
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByRole('heading', { name: operator.sessions.running })).toBeInTheDocument();
    // The read stays; the write is gone, rather than drawn and disabled.
    await expect(canvas.getByRole('link', { name: operator.sessions.open })).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sessions.stop })).toBeNull();
    // And the sentence stands where the control was, naming the role they have.
    await expect(
      canvas.getByText(fill(operator.sessions.stopRole, { role: 'viewer' }), { exact: true }),
    ).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/**
 * The role was lost under an open confirmation, and the way back is not gated.
 *
 * A viewer cannot reach this stage through the screen — the Stop is gone — so
 * the only way to be here is to have been an operator a moment ago: `whoami` is
 * re-read every thirty seconds (`useWhoAmI.ts`), which makes the role polled
 * state exactly as the list's `stoppable` is. Gating the confirmation on it
 * would leave `stage` at `stopping` with no running card, no start and nothing
 * to cancel with, which is the reload-only state the CTO review of PR #132 took
 * off this page (CTO review of PR #143).
 *
 * So *Let it run* is still here. What a confirmed stop gets is the node's 403,
 * which `LiveSessions` draws as the refusal panel and returns to the page with —
 * the same treatment the bootstrap session's 409 gets.
 */
export const AsViewerStopping: Story = {
  args: {
    identity: viewer,
    stage: 'stopping',
    running: { id: 's-0042', startedAt: '14:02 UTC', stoppable: true, open: { agreements: 2, gateSessions: 1 } },
  },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { name: operator.sessions.stopTitle })).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.sessions.stopCancel })).toBeInTheDocument();
  },
};

/** An officer may do everything an operator may, so the start is there too. */
export const AsOfficer: Story = {
  args: { identity: officer },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.sessions.start })).toBeInTheDocument();
  },
};

export const Empty: Story = {
  args: { sessions: [] },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
};
