import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { ProductUnavailable } from './ProductUnavailable';

const meta = {
  title: 'Product/Unavailable',
  component: ProductUnavailable,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Loading', 'Unreachable'] },
    docs: {
      description: {
        component:
          'The two states that are not a session: nothing yet, and nothing at all. Both say what they are and neither fills anything in — "Node unreachable" is a state the screen leaves as soon as the node answers, and until it does it shows the absence rather than the last thing it saw.',
      },
    },
  },
  args: { reason: 'loading' },
} satisfies Meta<typeof ProductUnavailable>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first read has not arrived. Nothing is filled in while it is waited for. */
export const Loading: Story = {
  render: (args) => (
    <div style={{ width: 1920, height: 1080 }} className="overflow-hidden rounded-xl border border-border">
      <ProductUnavailable {...args} />
    </div>
  ),
};

/** The node did not answer. The last state is not kept. */
export const Unreachable: Story = {
  args: { reason: 'unreachable' },
  render: (args) => (
    <div style={{ width: 1920, height: 1080 }} className="overflow-hidden rounded-xl border border-border">
      <ProductUnavailable {...args} />
    </div>
  ),
};
