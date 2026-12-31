import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { STANDARD_ORDER } from '../../lib/operator';
import { StandardChip } from './StandardChip';

const meta = {
  title: 'Operator console/9 — Standard chip',
  component: StandardChip,
  parameters: {
    docs: {
      description: {
        component:
          'The name of the standard the element beside it is an instance of. Smallest thing on its row, no colour of its own, one per element, never in a headline — the outcome colours of this product mean admitted, declined and blocked, and a chip borrowing one would cost a reader three seconds deciding whether it passed something.',
      },
    },
  },
  args: { id: 'cedar' },
} satisfies Meta<typeof StandardChip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** All eight, which is every chip the product will ever draw. */
export const All: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      {STANDARD_ORDER.map((id) => (
        <StandardChip key={id} id={id} />
      ))}
    </div>
  ),
};

/** Beside a value, which is the only place one ever appears. */
export const InPlace: Story = {
  render: () => (
    <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
      MCP endpoint
      <StandardChip id="mcp" />
    </p>
  ),
};
