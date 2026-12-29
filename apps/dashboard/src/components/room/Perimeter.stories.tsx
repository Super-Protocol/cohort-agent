import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { product } from '@/copy/product';
import { Perimeter, PerimeterBody, PerimeterBoundary, PerimeterHead } from './Perimeter';

const meta = {
  title: 'Room/Perimeter',
  component: Perimeter,
  parameters: {
    docs: {
      description: {
        component:
          'One organization’s enclave, drawn as a room. The wall is a structural line of `--wall-width` rather than a card border — the whole point of the component is that a viewer sees an edge, and the tone of that edge is a claim about the channel, never decoration.',
      },
    },
  },
  args: { label: product.room.perimeterTab, children: null },
} satisfies Meta<typeof Perimeter>;

export default meta;
type Story = StoryObj<typeof meta>;

function Filling({ name, subtitle }: { name: string; subtitle: string }) {
  return (
    <>
      <PerimeterHead mark="CL" name={name} subtitle={subtitle} />
      <PerimeterBody label={name}>
        <p className="text-sm text-muted-foreground">Everything an organization owns is drawn inside its wall.</p>
      </PerimeterBody>
      <PerimeterBoundary
        label={product.room.boundaryLabel}
        hint={product.room.boundaryHint}
        rule="Release aggregates and ranges when the sample is at least 10 people."
      />
    </>
  );
}

/** The four tones, side by side: neutral, live, declined, blocked. */
export const Tones: Story = {
  render: () => (
    <div className="canvas-plane grid grid-cols-4 gap-5 p-7">
      {(['neutral', 'live', 'declined', 'blocked'] as const).map((tone) => (
        <Perimeter
          key={tone}
          label={tone === 'live' ? product.room.perimeterTabLive : product.room.perimeterTab}
          tone={tone}
        >
          <Filling name="Clinic" subtitle={product.roles.clinic} />
        </Perimeter>
      ))}
    </div>
  ),
};

/** Present but not the subject. Never dimmed past readable. */
export const Quiet: Story = {
  render: () => (
    <div className="canvas-plane grid w-80 p-7">
      <Perimeter label={product.room.perimeterTab} state="quiet">
        <Filling name="Pharma" subtitle={product.roles.pharma} />
      </Perimeter>
    </div>
  ),
};

/** The longest organization name and rule that have to fit. */
export const LongText: Story = {
  render: () => (
    <div className="canvas-plane grid w-80 p-7">
      <Perimeter label={product.room.perimeterTabLive} tone="live">
        <Filling
          name="Regional University Teaching Hospital"
          subtitle="Holds the records for every participating ward"
        />
      </Perimeter>
    </div>
  ),
};
