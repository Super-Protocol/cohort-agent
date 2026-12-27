import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { verifyLines, verifyWithFailure } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { VerifyTerminal } from './VerifyTerminal';

const meta = {
  title: 'Verify/VerifyTerminal',
  component: VerifyTerminal,
  args: { status: 'done', lines: verifyLines, bundlePath: 'receipts/3f1c7a9b4e2d6058' },
  parameters: {
    review: { order: ['Verified', 'NotVerified', 'Running', 'BeforeItRuns', 'EmptyBundle', 'Narrow390'] },
    docs: {
      description: {
        component:
          'The closing scene. The component renders the CLI’s own stdout, classified by the CLI — it does not compose lines of its own, which is what keeps the last frame as checkable as the first. Each line carries a mark as well as a colour.',
      },
    },
  },
} satisfies Meta<typeof VerifyTerminal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Verified: Story = {};

/** What a real failure looks like. `not proven` is printed, never left silent. */
export const NotVerified: Story = { args: { lines: verifyWithFailure } };

export const Running: Story = { args: { status: 'running', lines: [] } };

export const BeforeItRuns: Story = { args: { status: 'idle', lines: [] } };

export const EmptyBundle: Story = { args: { status: 'done', lines: [] } };

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
