import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { datasets, officer, operatorIdentity, RECORDS_SERVER, realDatasets, viewer } from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { SourcesPage } from './SourcesPage';

/**
 * Where the records come from, and the one thing on the screen that is a choice.
 *
 * The records server is a container of this deployment's own Pod: its address is
 * in the measured spec and it is not a setting. What an operator binds is the
 * dataset. The dataset's attribute classes and its synthetic flag are attributes
 * of the signed entity set and therefore a boundary change — read-only here, with
 * a link to the editor and the reason on the screen.
 */
const meta = {
  title: 'Operator console/Data sources',
  component: SourcesPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Datasets', 'RealRecords', 'Binding', 'Unreachable', 'Laptop1440', 'AsViewer', 'Empty'] },
    docs: {
      description: {
        component:
          'A dataset the signed entity set does not declare cannot be bound: the engine would have nothing to evaluate a request against. Declaring it is a boundary change, which is an officer’s — and the card says so rather than refusing silently.',
      },
    },
  },
  args: { identity: operatorIdentity, server: RECORDS_SERVER, datasets, boundaryHref: '/console' },
} satisfies Meta<typeof SourcesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Datasets: Story = {
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.sources.undeclaredNote)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/**
 * The bound dataset is real, so the marker stops appearing — and the screen says
 * that in those words rather than letting a reader discover it from a badge that
 * is no longer there.
 */
export const RealRecords: Story = {
  args: { datasets: realDatasets },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sources.realWarning)).toBeInTheDocument();
  },
};

export const Binding: Story = {
  args: { stage: 'binding' },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
};

/** No list came back. What is bound stays bound, and the screen says so. */
export const Unreachable: Story = {
  args: { stage: 'unreachable' },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('alert')).toHaveTextContent(operator.sources.unreachable);
  },
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/** A viewer reads the datasets and binds nothing. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.sources.bind })).toBeNull();
  },
};

/** An officer may everything an operator may, binding included. */
export const AsOfficer: Story = {
  args: { identity: officer },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
};

/** Nothing bound: the agent can answer nothing, and nothing is filled in. */
export const Empty: Story = {
  args: { datasets: [], stage: 'empty' },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
};
