import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { clinic, labA, labC, longTextClinic, pharma } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { NodeCard } from './NodeCard';

const meta = {
  title: 'Nodes/NodeCard',
  component: NodeCard,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <div className="max-w-xl">
          <Story />
        </div>
      </IdentifierProvider>
    ),
  ],
  args: { node: clinic },
  parameters: {
    review: {
      order: [
        'Clinic',
        'Pharma',
        'AdmittedLab',
        'BlockedLab',
        'BeforeAnyChannel',
        'StaleEvidenceAndSoftSigner',
        'LongNameAndHostname',
        'Narrow390',
      ],
    },
  },
} satisfies Meta<typeof NodeCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Scene 1, the Clinic card: digest, cloud build and the boundary in three lines. */
export const Clinic: Story = {};

export const Pharma: Story = { args: { node: pharma } };

export const AdmittedLab: Story = {
  args: { node: labA, outcome: 'ADMITTED', showPolicy: false },
};

export const BlockedLab: Story = {
  args: { node: labC, outcome: 'BLOCKED', showPolicy: false },
};

/** Before the first handshake: no channel, and the card says so rather than implying it. */
export const BeforeAnyChannel: Story = {
  args: { node: { ...labA, channelEstablished: false }, showPolicy: false },
};

/** The platform caveat the design document names: a signer that is not hardware-bound. */
export const StaleEvidenceAndSoftSigner: Story = {
  args: {
    node: { ...clinic, evidenceFresh: false, signerHardwareBound: false },
  },
};

export const LongNameAndHostname: Story = {
  args: { node: longTextClinic },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
