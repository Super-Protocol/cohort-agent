import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { HASH_NEXT, HASH_NOW, preview, previewInvalid } from '../../fixtures/operator';
import { diffCountOf } from '../../lib/boundary-draft';
import { CedarPreview, HashChange, ValidationFailure } from './CedarPreview';

/**
 * The compiled set, with the lines this draft changes marked — and not in green
 * and red.
 *
 * Every other diff in the world is. `docs/visual-language.md` spends green, amber
 * and red on ADMITTED, DECLINED and BLOCKED and on nothing else, and this diff
 * sits on a console where a peer's outcome is drawn in exactly those three. So
 * the marks are structural and survive grayscale and the camera: a `+` or `−` in
 * a gutter of its own, a left rule, the added line at full weight on a raised
 * surface, the removed line struck through in the faint tone this design already
 * uses for something that is not there any more.
 */
const meta = {
  title: 'Operator console/Cedar preview',
  component: CedarPreview,
  parameters: {
    review: { order: ['Diff', 'Unchanged', 'Hashes', 'NoHashYet', 'Invalid'] },
    docs: {
      description: {
        component:
          'The node compiles the draft and returns the text; this screen marks the difference between it and the set the node is running. The browser never produces Cedar and never computes a hash — which is the whole reason the preview is honest.',
      },
    },
  },
  args: { lines: preview.lines },
} satisfies Meta<typeof CedarPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * One word in the sentence, four lines in two different rules.
 *
 * It is the argument for showing the Cedar beside the sentence at all: raising
 * the smallest group rewrites the floor inside `clinic-aggregates` *and* inside
 * `clinic-psi-run`, because running the matching protocol is a decision of its
 * own (SUP-1274).
 */
export const Diff: Story = {
  render: (args) => (
    <div className="h-[32rem] max-w-2xl">
      <CedarPreview {...args} className="h-full" />
    </div>
  ),
  play: async ({ canvas }) => {
    /* Both counts, so a reader knows how much moved before they scroll. Read off
       the same function the header reads them off, because the number is the
       fixture's and the assertion is about the header carrying it. */
    const { added, removed } = diffCountOf(preview.lines);
    expect(added).toBeGreaterThan(0);
    await expect(canvas.getByText(`${added} added · ${removed} removed`)).toBeInTheDocument();
  },
};

/** A draft that compiled to the set already running says so rather than nothing. */
export const Unchanged: Story = {
  args: { lines: preview.lines.map((line) => ({ text: line.text })) },
  render: (args) => (
    <div className="h-[24rem] max-w-2xl">
      <CedarPreview {...args} className="h-full" />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.boundary.review.unchanged)).toBeInTheDocument();
  },
};

export const Hashes: Story = {
  render: () => (
    <div className="max-w-2xl">
      <HashChange now={HASH_NOW} next={HASH_NEXT} />
    </div>
  ),
};

/**
 * No hash on the right, because the node computes the hash **after** it validates
 * (ADR-010 §2.2). A placeholder there would be a number no peer will ever see.
 */
export const NoHashYet: Story = {
  render: () => (
    <div className="max-w-2xl">
      <HashChange now={HASH_NOW} />
    </div>
  ),
};

/**
 * The validator's own message, rendered verbatim.
 *
 * The neutral error panel and not a red one: a configuration fault must not look
 * like a privacy decision (ADR-003).
 */
export const Invalid: Story = {
  render: () => (
    <div className="max-w-2xl">
      <ValidationFailure message={previewInvalid.validationMessage} />
    </div>
  ),
};
