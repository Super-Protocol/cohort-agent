import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { resultOverflowing, resultRange, resultSuppressed } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { CohortResultCard } from './CohortResultCard';

const meta = {
  title: 'Result/CohortResultCard',
  component: CohortResultCard,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <div className="max-w-md">
          <Story />
        </div>
      </IdentifierProvider>
    ),
  ],
  args: { result: resultRange },
} satisfies Meta<typeof CohortResultCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The answer the storyboard shows: a range, never a count. */
export const Range: Story = {};

/** Under k, the number is not rounded — it is withheld, and the card says which k. */
export const Suppressed: Story = { args: { result: resultSuppressed } };

/** Six digits on both sides of the dash, at the largest type size on the screen. */
export const OverflowingNumber: Story = { args: { result: resultOverflowing } };

export const NoResultYet: Story = { args: { result: undefined } };

export const Narrow390: Story = {
  args: { result: resultOverflowing },
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
