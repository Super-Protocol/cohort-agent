import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { deploymentFigures, officer, standardFacts, standardFactsNoModel, viewer } from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { OverviewPage } from './OverviewPage';

/**
 * The page a person lands on, and the one canonical place the standards live.
 *
 * Denis asked for the CEO's eight standards to be visible, "but reasonably";
 * the chips are where each one acts and this table is what they mean. Every row
 * is a fact the node serves about itself — library version, identifier, hash —
 * with a link to the screen where that standard does its work, named after the
 * screen rather than after the standard.
 */
const meta = {
  title: 'Operator console/Overview',
  component: OverviewPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Standards', 'NoModel', 'Loading', 'AsViewer', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'A standard this deployment does not run says so and shows no version: a table listing a library this Pod does not contain would be marketing on an evidence screen. SUP-1387 builds `GET /internal/console/facts` against this shape.',
      },
    },
  },
  args: {
    identity: officer,
    facts: standardFacts,
    deployment: deploymentFigures,
    evidenceDigest: clinic.evidenceDigest,
  },
} satisfies Meta<typeof OverviewPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** All eight, in the order a person meets them in the product. */
export const Standards: Story = {
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    for (const fact of standardFacts) {
      await expect(
        context.canvas.getByRole('rowheader', { name: operator.standards[fact.id].label }),
      ).toBeInTheDocument();
    }
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/**
 * A deployment whose pack names no model.
 *
 * The guardrails row has no fact, so it says there is none and shows no version
 * — the one row of this table that proves the other seven are facts.
 */
export const NoModel: Story = {
  args: { facts: standardFactsNoModel },
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.overview.unavailable)).toBeInTheDocument();
    await expect(canvas.queryByText(/NeMo Guardrails 0/)).toBeNull();
  },
};

/** While the node is answering: what it is waiting for, and the shape of it. */
export const Loading: Story = {
  args: { loading: true },
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.loading.facts)).toBeInTheDocument();
  },
};

/** Every role reads every page; this one has nothing to act on at all. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};
