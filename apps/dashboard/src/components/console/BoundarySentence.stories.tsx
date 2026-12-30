import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { boundarySlots } from '../../fixtures/product';
import { BoundarySentence } from './BoundarySentence';

const meta = {
  title: 'Console/Boundary sentence',
  component: BoundarySentence,
  parameters: {
    docs: {
      description: {
        component:
          'The organization’s boundary as one sentence a person can read out loud. The sentence **is** the policy: every slot is a value out of the signed Cedar set, and the Cedar text sits beside it so the two can be lined up character for character.',
      },
    },
  },
  args: { slots: boundarySlots },
} satisfies Meta<typeof BoundarySentence>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Editable: Story = {
  render: (args) => (
    <div className="max-w-5xl">
      <BoundarySentence {...args} />
    </div>
  ),
};

/** The same boundary for somebody who may read it and not change it. */
export const ReadOnly: Story = {
  args: { editable: false },
  render: (args) => (
    <div className="max-w-5xl">
      <BoundarySentence {...args} />
    </div>
  ),
};

/** Every attribute class an organization might list, in a narrow column. */
export const LongValues: Story = {
  args: {
    slots: boundarySlots.map((slot) =>
      slot.id === 'classes'
        ? { ...slot, value: 'diagnosis, biomarker, demographics, medication, procedure, laboratory result' }
        : slot,
    ),
  },
  render: (args) => (
    <div className="max-w-2xl">
      <BoundarySentence {...args} />
    </div>
  ),
};
