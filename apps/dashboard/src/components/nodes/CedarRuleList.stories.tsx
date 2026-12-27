import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { clinic, longTextClinic } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { CedarRuleList } from './CedarRuleList';

const meta = {
  title: 'Nodes/CedarRuleList',
  component: CedarRuleList,
  args: {
    rules: clinic.rules ?? [],
    approvedBy: clinic.policyApprovedBy,
    policyHash: clinic.policyHash,
    className: 'max-w-md',
  },
} satisfies Meta<typeof CedarRuleList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three lines the storyboard puts on the Clinic card. */
export const ThreeLines: Story = {};

export const NoPolicyLoaded: Story = {
  args: { rules: [], approvedBy: undefined, policyHash: undefined },
};

export const LongRuleAndLongOfficerName: Story = {
  args: {
    rules: longTextClinic.rules ?? [],
    approvedBy: longTextClinic.policyApprovedBy,
  },
};

export const Narrow390: Story = {
  args: { className: undefined },
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
