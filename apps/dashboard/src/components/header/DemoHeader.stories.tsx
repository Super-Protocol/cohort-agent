import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { boardLabs, boardQuestion, FROZEN_NOW } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { DemoHeader } from './DemoHeader';

const meta = {
  title: 'Header/DemoHeader',
  component: DemoHeader,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <Story />
      </IdentifierProvider>
    ),
  ],
  args: { state: boardLabs.header, now: FROZEN_NOW },
  parameters: {
    docs: {
      description: {
        component:
          'The only persistent element of the recording: clock, elapsed counter, both pinned digests, synthetic-data marker. The playback indicator appears only while a segment is genuinely sped up.',
      },
    },
  },
} satisfies Meta<typeof DemoHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Scene 2 is the one scene with a playback indicator. */
export const WithPlaybackIndicator: Story = {
  args: { state: boardQuestion.header },
};

/**
 * The clock a deployment shows: the node's own `observedAt`, read again on every
 * poll. `now` is the story override and is not set here, so this is the path the
 * recording takes.
 */
export const ClockFromTheNode: Story = {
  args: {
    state: { ...boardLabs.header, observedAt: '2026-12-27T14:04:11.000Z' },
    now: undefined,
  },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
