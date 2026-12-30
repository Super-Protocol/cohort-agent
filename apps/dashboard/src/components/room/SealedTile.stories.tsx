import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { product } from '@/copy/product';
import { SealedTile } from './SealedTile';

const meta = {
  title: 'Room/Sealed tile',
  component: SealedTile,
  parameters: {
    docs: {
      description: {
        component:
          'One kind of thing that stays inside a perimeter, with how many of it there are. The lock marks the row as something the boundary does not let out; the count is the node’s own count and is never re-rounded here.',
      },
    },
  },
  args: { label: 'Discharge notes read', count: '2140' },
} satisfies Meta<typeof SealedTile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Shelf: Story = {
  render: () => (
    <div className="grid max-w-md gap-2">
      <SealedTile label="Discharge notes read" count="2140" />
      <SealedTile label="Model calls inside the perimeter" count="86" note={product.room.insideOnly} />
      <SealedTile label="Candidate rows evaluated" count="412" />
      <SealedTile label="PSI rounds exchanged" count="2" />
    </div>
  ),
};

/** A label longer than the tile and a count wider than the column. */
export const Overflowing: Story = {
  render: () => (
    <div className="grid max-w-md gap-2">
      <SealedTile label="Structured observations evaluated against every criterion in the brief" count="1284903" />
    </div>
  ),
};
