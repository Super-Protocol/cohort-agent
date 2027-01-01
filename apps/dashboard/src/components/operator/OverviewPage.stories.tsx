import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  deploymentFigures,
  officer,
  servedFacts,
  standardFacts,
  standardFactsNoModel,
  viewer,
} from '../../fixtures/operator';
import { clinic } from '../../fixtures/session';
import { standardFactsOf } from '../../lib/standards';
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
    review: { order: ['Standards', 'SessionsRecorded', 'AsServed', 'NoModel', 'Loading', 'AsViewer', 'Laptop1440'] },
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
 * **The page this release actually serves**, from the document the node serves.
 *
 * The frame above is the design: three figures and a link on all eight rows. This
 * one is what a person opens — `standardFactsOf` over `GET /internal/console/facts`
 * (`servedFacts`), with no `deployment` prop and the live link map. Both are here
 * so the difference is reviewed rather than discovered:
 *
 * - **No figures.** The first is a *generation*, and a node keeps generations
 *   only once SUP-1380 lands the sealed state; `0` there would claim a history
 *   this node has not kept. *Peers approved* comes with SUP-1381, *Sessions
 *   recorded* with SUP-1382. The evidence digest is on the nav's foot.
 * - **Four dashes.** MCP, SPIFFE, OAuth and NeMo Guardrails have no screen in
 *   this console yet, so their rows draw no link rather than a control that does
 *   nothing (SUP-1344) — and the lede says exactly that, which is why it was
 *   rewritten: the approved frame's *"Each links to where that standard does its
 *   work"* was false the moment four rows stopped doing it.
 * - **Four links**, each named after the screen it opens: Boundary, Peers,
 *   Sessions, Receipts.
 *
 * The one thing an end-to-end test cannot answer is whether four dashes in a
 * column read as four faults. That is what this story is for (Design Engineer,
 * 2026-12-31).
 */
/**
 * The page as it ships: one figure, because one of the three has something true
 * in it (SUP-1420).
 *
 * `Sessions recorded` is the node's own row count, which stopped being one the
 * moment an operator could start a session from the console. The other two cards
 * are not drawn rather than drawn empty, and the row keeps the card size the rest
 * of the console uses.
 */
export const SessionsRecorded: Story = {
  args: { deployment: { sessions: '12' } },
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.overview.sessions)).toBeInTheDocument();
    await expect(canvas.getByText('12')).toBeInTheDocument();
    await expect(canvas.queryByText(operator.overview.generation)).toBeNull();
    await expect(canvas.queryByText(operator.overview.peers)).toBeNull();
  },
};

export const AsServed: Story = {
  args: { facts: standardFactsOf(servedFacts, new Date('2026-12-31T14:09:00.000Z')), deployment: undefined },
  render: (args) => (
    <Stage>
      <OverviewPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    // The figures are not drawn at all, rather than drawn empty.
    await expect(canvas.queryByText(operator.overview.generation)).toBeNull();
    await expect(canvas.queryByText(operator.overview.peers)).toBeNull();

    const rows = canvas.getAllByRole('row').slice(1);
    const linked = rows.filter((row) => row.querySelector('a') !== null);
    const dashed = rows.filter((row) => row.querySelector('a') === null);
    /* Four since SUP-1419. `IETF RATS` had pointed at `/console#peers` — the
       fragment the read-only console's peer table answers to — and a deployment
       with an identity provider has the boundary editor on that path, so the row
       drew no link at all from SUP-1400 on: a row that sends a reader looking for
       a table the screen does not have is the thing this page exists not to be.
       It has somewhere to go now, which is the peers screen itself. */
    await expect(linked).toHaveLength(4);
    await expect(dashed).toHaveLength(4);

    // Named after the screen, not after the standard.
    for (const name of [operator.nav.boundary, operator.nav.sessions, operator.nav.receipts, operator.nav.peers]) {
      await expect(canvas.getByRole('link', { name })).toBeInTheDocument();
    }
    // The row that proves the other seven are facts, on the page as served.
    await expect(canvas.getByText(operator.overview.unavailable)).toBeInTheDocument();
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
