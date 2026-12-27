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

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
