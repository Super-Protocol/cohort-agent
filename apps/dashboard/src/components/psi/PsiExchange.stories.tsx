import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { psiDone, psiIdle, psiRunning } from '@/fixtures/session';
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
    review: { order: ['Done', 'Running', 'NotStarted', 'LargeIntersection', 'Narrow390'] },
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

/** A five-figure intersection: the number grows, the layout does not move. */
export const LargeIntersection: Story = {
  args: { state: { ...psiDone, matches: 128_412, selfSizeBucket: '100k–200k', peerSizeBucket: '100k–200k' } },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
