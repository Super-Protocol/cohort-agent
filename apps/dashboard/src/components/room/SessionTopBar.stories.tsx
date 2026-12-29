import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { SessionTopBar } from './SessionTopBar';

const PARTIES = [
  { name: 'Pharma', live: true },
  { name: 'Clinic', live: true },
  { name: 'Lab A', live: true },
  { name: 'Lab B' },
  { name: 'Lab C' },
];

const meta = {
  title: 'Room/Session top bar',
  component: SessionTopBar,
  parameters: {
    docs: {
      description: {
        component:
          'Who is in this session, how long it has been running, and the two things a person can do with it. Identifiers are deliberately absent: the pinned digests that used to be the largest thing on this bar live in the receipts view, because a digest is what you check afterwards, not what you watch.',
      },
    },
  },
  args: {
    title: 'Cohort feasibility — brief BRF-0042',
    subtitle: 'Session s-cohort · five organizations · opened 20:39:04 UTC',
    parties: PARTIES,
    elapsed: '02:23',
    running: true,
  },
} satisfies Meta<typeof SessionTopBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {
  render: (args) => (
    <div className="w-[1600px]">
      <SessionTopBar {...args} />
    </div>
  ),
};

export const Finished: Story = {
  args: { running: false, elapsed: '04:38' },
  render: (args) => (
    <div className="w-[1600px]">
      <SessionTopBar {...args} />
    </div>
  ),
};

/** A study title longer than the bar, at the laptop width. */
export const LongTitle: Story = {
  args: {
    title: 'Cohort feasibility for a multi-site observational study of biomarker X across five organizations',
    subtitle: 'Session s-cohort-2026-12-28-evening · five organizations · opened 20:39:04 UTC',
  },
  render: (args) => (
    <div className="w-[1100px]">
      <SessionTopBar {...args} />
    </div>
  ),
};

/** Two organizations, which is the smallest a session can be. */
export const TwoParties: Story = {
  args: { parties: PARTIES.slice(0, 2) },
  render: (args) => (
    <div className="w-[1600px]">
      <SessionTopBar {...args} />
    </div>
  ),
};

/** Both actions, as the live room carries them: the receipts, and the verdict. */
export const BothActions: Story = {
  args: { onReceipts: () => {}, onVerify: () => {} },
  render: (args) => (
    <div className="w-[1600px]">
      <SessionTopBar {...args} />
    </div>
  ),
};
