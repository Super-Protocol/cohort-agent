import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { sessions } from '../../fixtures/product';
import { SessionsList } from './SessionsList';

const meta = {
  title: 'Console/Sessions list',
  component: SessionsList,
  parameters: {
    docs: {
      description: {
        component:
          'The page a person actually lands on. Deliberately a plain table: it is the index, not the story. The empty state says what will put a row here, because a console on a node that has never been asked anything is the common first screen.',
      },
    },
  },
  args: { sessions },
} satisfies Meta<typeof SessionsList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Rows: Story = {
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};

export const Empty: Story = {
  args: { sessions: [] },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};

/** A session that has not been verified yet. */
export const NotYetVerified: Story = {
  args: { sessions: sessions.map((session) => ({ ...session, verdict: undefined })) },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};
