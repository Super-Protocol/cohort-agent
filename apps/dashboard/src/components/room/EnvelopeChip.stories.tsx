import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { EnvelopeChip } from './EnvelopeChip';

const meta = {
  title: 'Room/Envelope',
  component: EnvelopeChip,
  parameters: {
    docs: {
      description: {
        component:
          'A typed message — the only thing that can cross a boundary. It always names its own schema, because the claim is structural: a message with no field for a record cannot carry one. A sealed envelope is bytes neither side can read and never gets a stamp.',
      },
    },
  },
  args: { direction: 'out', schema: 'LabRequest' },
} satisfies Meta<typeof EnvelopeChip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Inbound, outbound, sealed, and one still being written. */
export const Kinds: Story = {
  render: () => (
    <div className="grid max-w-md gap-2.5">
      <EnvelopeChip direction="in" schema="CohortCriteria" note="from Pharma" stamp="admitted" />
      <EnvelopeChip direction="out" schema="LabRequest" note="one per laboratory" stamp="no records" />
      <EnvelopeChip direction="out" schema="PsiRound" note="blinded bytes" tone="sealed" />
      <EnvelopeChip direction="out" schema="CohortResult" note="to Pharma" stamp="k ≥ 10, width 20" />
      <EnvelopeChip direction="out" schema="CohortResult" note="not yet sent" tone="pending" />
    </div>
  ),
};

/** The longest summary a node can produce has to truncate, not escape. */
export const LongNote: Story = {
  render: () => (
    <div className="grid max-w-md gap-2.5">
      <EnvelopeChip
        direction="in"
        schema="CohortCriteria"
        note="Three criteria, three attribute classes, purpose: cohort feasibility for a multi-site study"
        stamp="admitted"
      />
    </div>
  ),
};
