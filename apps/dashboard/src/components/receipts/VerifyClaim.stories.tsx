import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { product } from '../../copy/product';
import { verifyClaimOf } from '../../lib/product/compose';
import { VerifyClaim } from './VerifyClaim';

/** The node's row for this session once it has served an end for it. */
const ENDED = {
  id: 's-cohort',
  participants: ['Clinic', 'Pharma'],
  end: 'range' as const,
  outcomes: { admitted: 2, declined: 1, blocked: 1 },
  startedAt: '2026-12-28T20:34:08.000Z',
  endedAt: '2026-12-28T20:41:50.000Z',
  // A session that reached its end holds nothing open, and was stoppable while it
  // ran — `stoppedAt` is what would say an operator ended it (ADR-010 §5.1).
  open: { agreements: 0, gateSessions: 0 },
  stoppable: true,
};

const meta = {
  title: 'Receipts/Session claim',
  component: VerifyClaim,
  parameters: {
    review: { order: ['Running', 'Ended'] },
    docs: {
      description: {
        component:
          'What the verdict area says before a verify report reaches the screen: the session’s own state in the present tense, with the receipt count that is the list below it, and the grey seal every one of those receipts carries (SUP-1355).',
      },
    },
  },
  decorators: [
    (Story) => (
      <div className="bg-background p-7">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof VerifyClaim>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Mid-session, which is where "No verify run yet" used to be. */
export const Running: Story = {
  args: verifyClaimOf(47, [], 's-cohort'),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading')).toHaveTextContent('47 receipts');
    // Not a fourth verdict: the banner carries none of the three words.
    for (const word of [product.receipts.verdict.verified, product.receipts.verdict.notVerified]) {
      await expect(canvas.queryByText(word)).toBeNull();
    }
    // The mark is the receipt in its claimed state, named for a reader who
    // cannot see that it is grey.
    await expect(canvas.getByRole('img', { name: product.receipts.claim.document })).toBeInTheDocument();
  },
};

/** After it, where loading the report is the thing to do. */
export const Ended: Story = {
  args: verifyClaimOf(68, [ENDED], 's-cohort'),
};
