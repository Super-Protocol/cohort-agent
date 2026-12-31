import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  expiredOfficer,
  expiringOfficer,
  longNameOfficer,
  officer,
  operatorIdentity,
  staleAuthOfficer,
  viewer,
} from '../../fixtures/operator';
import { SessionBanner, SignedInAs, StepUpNote, WhoAmI } from './SignedInAs';

/**
 * Who is signed in, and the three things that can be true of their session.
 *
 * The role is a word rather than a tint, because three roles in three colours is
 * a legend a reader has to learn and the word fits in the space the tint would
 * have taken. Only the officer's pill carries an accent, and only because that is
 * the role whose presence changes what every other screen draws.
 */
const meta = {
  title: 'Operator console/Signed in as',
  component: SignedInAs,
  parameters: {
    docs: {
      description: {
        component:
          'The header strip, the whole of whoami as a panel, and the two states of a session running out. A receipt carries a hash of the account and no name, so the panel shows both and says which is which.',
      },
    },
  },
  args: { identity: officer },
} satisfies Meta<typeof SignedInAs>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The header strip, at all three roles and at the longest name. */
export const Header: Story = {
  render: () => (
    <div className="grid max-w-2xl gap-4">
      {[officer, operatorIdentity, viewer, longNameOfficer].map((identity) => (
        <div key={identity.name} className="flex justify-end rounded-xl border border-border bg-surface-1 p-4">
          <SignedInAs identity={identity} />
        </div>
      ))}
    </div>
  ),
};

/** The whole of `whoami`, which is where the subject hash is explained. */
export const Who: Story = {
  render: (args) => (
    <div className="max-w-3xl">
      <WhoAmI identity={args.identity} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.header.subjectNote)).toBeInTheDocument();
  },
};

export const WhoOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <div className="max-w-3xl">
      <WhoAmI identity={args.identity} />
    </div>
  ),
};

export const WhoViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <div className="max-w-3xl">
      <WhoAmI identity={args.identity} />
    </div>
  ),
};

/** Four minutes left. The sentence has to say that the draft is not lost. */
export const Expiring: Story = {
  args: { identity: expiringOfficer },
  render: (args) => (
    <div className="max-w-3xl">
      <SessionBanner identity={args.identity} />
    </div>
  ),
};

/** Nothing left: the node will not accept a change under this token. */
export const Expired: Story = {
  args: { identity: expiredOfficer },
  render: (args) => (
    <div className="max-w-3xl">
      <SessionBanner identity={args.identity} />
    </div>
  ),
};

/** A session with time on it draws no banner at all. */
export const NoBanner: Story = {
  render: (args) => (
    <div className="max-w-3xl rounded-xl border border-dashed border-border-strong p-6 text-sm text-muted-foreground">
      <SessionBanner identity={args.identity} />
      Nothing is drawn above this line.
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByText(operator.session.expiredTitle)).toBeNull();
  },
};

/**
 * The node wants a fresh authentication before it signs (ADR-010 §6).
 *
 * Its own panel rather than a disabled apply: a person who cannot tell why the
 * apply is refusing will press it again. It names how long ago they actually
 * authenticated, which a silent token refresh does not move.
 */
export const StepUp: Story = {
  args: { identity: staleAuthOfficer },
  render: (args) => (
    <div className="max-w-3xl">
      <StepUpNote identity={args.identity} />
    </div>
  ),
};
