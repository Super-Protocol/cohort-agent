import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { draftChanged, draftTwoChanges, draftUnchanged } from '../../fixtures/operator';
import { expectNoOverflow, narrowViewport } from '../../test/narrow';
import { DraftSentence } from './DraftSentence';

/**
 * The boundary while somebody is changing it.
 *
 * The same sentence as the applied one, read out of the same file, with a heading
 * that says it is not in force, the allowed values in the flow of the page rather
 * than in a popover over the words they change, and the change line in the words
 * ADR-010 §2.6 fixes for the history — so the line an officer reads before
 * applying and the line the history shows afterwards are the same line.
 */
const meta = {
  title: 'Operator console/Draft sentence',
  component: DraftSentence,
  parameters: {
    review: { order: ['Unchanged', 'Changed', 'ChoicesOpen', 'FloorOpen', 'TwoChanges', 'Narrow'] },
    docs: {
      description: {
        component:
          'A moved slot is outlined rather than re-coloured: its colour already says whether the rule permits or forbids, and a second meaning on the same surface is one too many.',
      },
    },
  },
  args: { slots: draftUnchanged },
} satisfies Meta<typeof DraftSentence>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unchanged: Story = {
  render: (args) => (
    <div className="max-w-4xl">
      <DraftSentence {...args} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.boundary.draftUnchanged)).toBeInTheDocument();
  },
};

export const Changed: Story = {
  args: { slots: draftChanged },
  render: (args) => (
    <div className="max-w-4xl">
      <DraftSentence {...args} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText('smallest group')).toBeInTheDocument();
  },
};

/**
 * The classes a signed entity set declares, under the sentence they change.
 *
 * A **list** slot: a choice adds or drops a member rather than replacing the
 * value, so `aria-pressed` says whether that class is in the boundary. Nothing
 * here can name a class the officer's entity set does not declare, and the node
 * refuses one by name.
 */
export const ChoicesOpen: Story = {
  args: { slots: draftTwoChanges, openSlot: 'classes' },
  render: (args) => (
    <div className="max-w-4xl">
      <DraftSentence {...args} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'diagnosis' })).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getByRole('button', { name: 'demographics' })).toHaveAttribute('aria-pressed', 'false');
    await expect(canvas.getByText(operator.boundary.choiceListNote)).toBeInTheDocument();
  },
};

/**
 * The floor, which is typed (SUP-1400).
 *
 * No signed document bounds it — the compiler takes any whole number of at least
 * one — so a list of round numbers here would be a constraint the boundary does
 * not have. The refusal, where there is one, is the node's.
 */
export const FloorOpen: Story = {
  args: { slots: draftChanged, openSlot: 'minimum' },
  render: (args) => (
    <div className="max-w-4xl">
      <DraftSentence {...args} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText(operator.boundary.numberTitle)).toHaveValue(25);
    await expect(canvas.getByText(operator.boundary.numberNote)).toBeInTheDocument();
  },
};

/** Two slots at once, which is what the change line has to wrap for. */
export const TwoChanges: Story = {
  args: { slots: draftTwoChanges },
  render: (args) => (
    <div className="max-w-4xl">
      <DraftSentence {...args} />
    </div>
  ),
};

/** Nothing overflows at 390px, even though no phone uses this console. */
export const Narrow: Story = {
  args: { slots: draftTwoChanges, openSlot: 'classes' },
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
