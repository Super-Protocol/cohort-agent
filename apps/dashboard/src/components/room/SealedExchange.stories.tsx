import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { product } from '@/copy/product';
import { psiDone, psiIdle, psiLaboratory, psiRunning } from '../../fixtures/session';
import { SealedExchange } from './SealedExchange';

const meta = {
  title: 'Room/Sealed exchange',
  component: SealedExchange,
  parameters: {
    docs: {
      description: {
        component:
          'Private set intersection, drawn as what it is: two sets of bytes neither side can read, and one number coming out. The tokens never resolve into glyphs at any zoom — that is the claim. The count is the cardinality **before** rounding, and it is rendered inside the requester’s own wall and nowhere else.',
      },
    },
  },
  args: { psi: psiDone, selfLabel: product.sealed.selfLabel, peerLabel: product.sealed.peerLabel },
} satisfies Meta<typeof SealedExchange>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished run with its count. */
export const Done: Story = {
  render: (args) => (
    <div className="max-w-2xl">
      <SealedExchange {...args} />
    </div>
  ),
};

/** Mid-run: a number that does not exist yet is never guessed at. */
export const Running: Story = {
  args: { psi: psiRunning },
  render: (args) => (
    <div className="max-w-2xl">
      <SealedExchange {...args} />
    </div>
  ),
};

/**
 * The responder half produces no count at all, so an empty result here is the
 * protocol working rather than a run that never started (SUP-1284).
 */
export const Responder: Story = {
  args: { psi: psiLaboratory },
  render: (args) => (
    <div className="max-w-2xl">
      <SealedExchange {...args} />
    </div>
  ),
};

/** Before the first round. */
export const Idle: Story = {
  args: { psi: psiIdle },
  render: (args) => (
    <div className="max-w-2xl">
      <SealedExchange {...args} />
    </div>
  ),
};
