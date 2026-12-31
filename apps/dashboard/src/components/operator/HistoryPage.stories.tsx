import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { generations, officer, viewer } from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { HistoryPage } from './HistoryPage';

/**
 * Every generation this node has served, read from its own `boundary.applied`
 * receipts.
 *
 * The row is ADR-010 §2.6's line as a table — *when · who · what moved · meaning
 * hash old → new* — and the hash column carries **both** halves, because that is
 * what makes the chain readable: this row's previous hash is the row below it,
 * down to generation 0, which is the set in the signed pack.
 */
const meta = {
  title: 'Operator console/Change history',
  component: HistoryPage,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Rows', 'Laptop1440', 'AsViewer', 'Empty'] },
    docs: {
      description: {
        component:
          'Append-only. A rollback is a new generation whose meaning is an older one, with its own signature and its own receipt — a row that disappeared when somebody undid it would be a history that cannot be audited.',
      },
    },
  },
  /* Every generation ≥ 1 has a receipt and this deployment serves a way into
     each of them, which is the state a reader of a real node is in: the rows
     *are* receipts (review item 8). */
  args: {
    identity: officer,
    generations,
    receiptHrefs: Object.fromEntries(
      generations.flatMap((entry) => (entry.receiptSpanId === undefined ? [] : [[entry.receiptSpanId, '/receipts']])),
    ),
  },
} satisfies Meta<typeof HistoryPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Rows: Story = {
  render: (args) => (
    <Stage>
      <HistoryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.history.anchored)).toBeInTheDocument();
    /* One `Open` per generation that has a receipt — four of the five rows.
       Generation 0 is the one with none: nobody applied it through a console. */
    await expect(context.canvas.getAllByRole('link', { name: operator.history.receipt })).toHaveLength(4);
    /* The rollback is its own column and never offered on the running set or
       on the anchor, so it is three of the five rows. */
    await expect(context.canvas.getAllByRole('button', { name: operator.history.rollback })).toHaveLength(3);
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <HistoryPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: ['main'] }),
};

/** A viewer reads every row and is offered no rollback. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <HistoryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.history.rollback })).toBeNull();
  },
};

/** A node still running the set it was deployed with. */
export const Empty: Story = {
  args: { generations: [] },
  render: (args) => (
    <Stage>
      <HistoryPage {...args} />
    </Stage>
  ),
};
