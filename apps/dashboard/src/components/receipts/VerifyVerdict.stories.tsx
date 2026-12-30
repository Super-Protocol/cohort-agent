import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { VerifyVerdict } from './VerifyVerdict';

/**
 * The anchor is the **directory** `verify --trust` was given, which is what the
 * report carries in `trustAnchor`. A story that handed this banner a digest is why
 * the live screen read `CHECKED AGAINST /home/de` for a release (SUP-1336).
 */
const ANCHOR = '/home/auditor/cohort-agent/recordings/2026-12-28/anchor';
/** A chart-mounted anchor, short enough to be shown exactly as the run was given it. */
const MOUNTED_ANCHOR = '/etc/cohort-agent/anchor';
const NOTE = 'pinned 26 Dec, before the session opened';

const meta = {
  title: 'Receipts/Verdict',
  component: VerifyVerdict,
  parameters: {
    docs: {
      description: {
        component:
          'What `verify` concluded, in the CLI’s own three words. The three are never conflated and never softened: INCOMPLETE means a claim could not be checked either way, which is not a failure and not a pass.',
      },
    },
  },
  args: { verdict: 'VERIFIED', anchor: ANCHOR, anchorNote: NOTE },
} satisfies Meta<typeof VerifyVerdict>;

export default meta;
type Story = StoryObj<typeof meta>;

/** All three, which is the only way to see that they are three. */
export const EveryVerdict: Story = {
  render: (args) => (
    <div className="grid w-[1400px] gap-4">
      <VerifyVerdict {...args} verdict="VERIFIED" />
      <VerifyVerdict {...args} verdict="INCOMPLETE" />
      <VerifyVerdict {...args} verdict="NOT VERIFIED" />
    </div>
  ),
};

/**
 * The two shapes a real anchor arrives in: a path from the machine the run happened
 * on, and the directory a chart mounts. The long one keeps the end of its path, the
 * short one is shown whole, and both carry the full value in `title`.
 */
export const AnchorPaths: Story = {
  render: (args) => (
    <div className="grid w-[1400px] gap-4">
      <VerifyVerdict {...args} anchor={ANCHOR} />
      <VerifyVerdict {...args} anchor={MOUNTED_ANCHOR} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const shown = [...canvasElement.querySelectorAll<HTMLElement>('button[title] code')].map(
      (code) => code.textContent ?? '',
    );
    expect(shown).toEqual(['…/recordings/2026-12-28/anchor', MOUNTED_ANCHOR]);
  },
};

/** Grayscale: the word has to carry the verdict when the colour cannot. */
export const WithoutColour: Story = {
  render: (args) => (
    <div className="grid w-[1400px] gap-4" style={{ filter: 'grayscale(1)' }}>
      <VerifyVerdict {...args} verdict="VERIFIED" />
      <VerifyVerdict {...args} verdict="NOT VERIFIED" />
    </div>
  ),
};
