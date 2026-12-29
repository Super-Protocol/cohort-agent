import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import type { ChannelState } from '@/lib/room';
import { Channel } from './Channel';

const meta = {
  title: 'Room/Channel',
  component: Channel,
  parameters: {
    docs: {
      description: {
        component:
          'The connection between two perimeters. It runs wall to wall and is thick enough to read on a still frame — the first version was a dashed stub with a pill over it and read as decoration. State is derived from the handshake outcome and never stored.',
      },
    },
  },
  args: { state: 'live' },
} satisfies Meta<typeof Channel>;

export default meta;
type Story = StoryObj<typeof meta>;

const STATES: ChannelState[] = ['idle', 'live', 'declined', 'cut'];

/** All four states, each between two walls so the gap is the real one. */
export const States: Story = {
  render: () => (
    <div className="canvas-plane grid gap-6 p-7">
      {STATES.map((state) => (
        <div key={state} className="grid h-20 grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] items-stretch">
          <div className="wall rounded-2xl border-wall bg-floor" />
          <Channel state={state} />
          <div className="wall rounded-2xl border-wall bg-floor" />
        </div>
      ))}
    </div>
  ),
};

/** A message on the wire. Only a live channel ever carries one. */
export const Carrying: Story = {
  render: () => (
    <div className="canvas-plane grid h-24 grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] items-stretch p-7">
      <div className="wall rounded-2xl border-wall-live bg-floor" />
      <Channel state="live" carrying="CohortResult" showLabel={false} />
      <div className="wall rounded-2xl border-wall-live bg-floor" />
    </div>
  ),
};

/** Three stacked channels, which is what the laboratory column looks like. */
export const Stacked: Story = {
  render: () => (
    <div className="canvas-plane flex h-72 flex-col gap-4 p-7">
      {(['live', 'declined', 'cut'] as ChannelState[]).map((state) => (
        <Channel key={state} state={state} className="flex-1" />
      ))}
    </div>
  ),
};
