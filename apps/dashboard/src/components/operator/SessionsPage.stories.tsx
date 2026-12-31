import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { officer, operatorIdentity, sessionTemplate, viewer } from '../../fixtures/operator';
import { sessions } from '../../fixtures/product';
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
      order: ['List', 'Template', 'Starting', 'Running', 'Stopping', 'Many', 'Laptop1440', 'AsViewer', 'Empty'],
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
    await expectNothingCropped({ ...context, scrolls: ['main'] });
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

export const Running: Story = {
  args: { stage: 'running', running: { id: 's-0042', startedAt: '14:02 UTC' }, roomHref: '/' },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
};

/** Stopping is two steps, and the second one says what it leaves behind. */
export const Stopping: Story = {
  args: { stage: 'stopping', running: { id: 's-0042', startedAt: '14:02 UTC' } },
  render: (args) => (
    <Stage>
      <SessionsPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sessions.stopNote)).toBeInTheDocument();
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
