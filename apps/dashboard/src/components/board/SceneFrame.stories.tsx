import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { SceneFrame } from './SceneFrame';

const meta = {
  title: 'Board/SceneFrame',
  component: SceneFrame,
  args: { children: null },
  parameters: {
    docs: {
      description: {
        component:
          'The 1920×1080 review stage. A wrapper for looking at a scene at recording size; the board inside it stays fluid.',
      },
    },
  },
} satisfies Meta<typeof SceneFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  render: () => (
    <SceneFrame className="border border-border">
      <div className="flex h-full items-center justify-center font-mono text-sm text-muted-foreground">1920 × 1080</div>
    </SceneFrame>
  ),
};
