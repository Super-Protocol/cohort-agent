import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { copy } from '@/copy/dashboard';
import { StepRow } from './StepRow';

const meta = {
  title: 'Primitives/StepRow',
  component: StepRow,
  args: { label: copy.handshake.steps.evidence, state: 'pending' },
} satisfies Meta<typeof StepRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EveryState: Story = {
  render: () => (
    <ol className="flex max-w-md flex-col gap-2.5">
      <StepRow index={0} label={copy.handshake.steps.evidence} state="pass" />
      <StepRow index={1} label={copy.handshake.steps.chain} state="active" />
      <StepRow index={2} label={copy.handshake.steps.digest} state="pending" />
      <StepRow index={3} label={copy.handshake.steps.boundary} state="skipped" />
      <StepRow
        index={4}
        label={copy.handshake.steps.digest}
        state="fail"
        detail="observed digest is not in the approved list"
      />
    </ol>
  ),
};
