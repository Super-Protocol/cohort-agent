import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { SyntheticDataBadge } from './SyntheticDataBadge';

const meta = {
  title: 'Primitives/SyntheticDataBadge',
  component: SyntheticDataBadge,
  parameters: {
    docs: {
      description: {
        component:
          'Mounted in the persistent header, so no frame of the recording is without it. ADR-007 item 8 requires the marker; this is where it lands on screen.',
      },
    },
  },
} satisfies Meta<typeof SyntheticDataBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
