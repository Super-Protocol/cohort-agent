import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { psiDone, psiIdle, psiLaboratory, psiRunning } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { PsiExchange } from './PsiExchange';

const meta = {
  title: 'PSI/PsiExchange',
  component: PsiExchange,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <div className="max-w-3xl">
          <Story />
        </div>
      </IdentifierProvider>
    ),
  ],
  args: { state: psiDone },
  parameters: {
    review: { order: ['Done', 'Running', 'NotStarted', 'ServerHalf', 'LargeIntersection', 'Narrow390'] },
    docs: {
      description: {
        component:
          'Two lists, sealed bytes between them, one number out. Set sizes are shown as buckets and the note states that sizes are inferable from message lengths — the measured limit is on the screen rather than behind it.',
      },
    },
  },
} satisfies Meta<typeof PsiExchange>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Done: Story = {};

export const Running: Story = { args: { state: psiRunning } };

export const NotStarted: Story = { args: { state: psiIdle } };

/**
 * The laboratory's half of a finished run.
 *
 * Two rounds, its own size bucket, and three absences the protocol produced rather than the
 * session: no count, no result hash, and the peer's size on the peer's own receipt. The panel
 * says which kind of nothing each is — `Not started` under `Rounds 2/2` was what SUP-1284 was
 * filed on.
 */
export const ServerHalf: Story = { args: { state: psiLaboratory } };

/** A five-figure intersection: the number grows, the layout does not move. */
export const LargeIntersection: Story = {
  args: { state: { ...psiDone, matches: 128_412, selfSizeBucket: '100k–200k', peerSizeBucket: '100k–200k' } },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
