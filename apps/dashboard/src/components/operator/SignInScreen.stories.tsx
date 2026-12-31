import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { PROVIDER } from '../../fixtures/operator';
import { Stage } from '../../test/stage';
import { SignInScreen } from './SignInScreen';

const meta = {
  title: 'Operator console/1 — Sign in',
  component: SignInScreen,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['Idle', 'Signing', 'StepUp', 'NoRole', 'Unreachable', 'Rejected', 'Laptop1440'] },
    docs: {
      description: {
        component:
          'The one screen in front of the door: what the console is for, the way in, and what stays public without it. Three failures, because a person can act on each of them and they are not the same person.',
      },
    },
  },
  args: { organizationName: 'Clinic', provider: PROVIDER, verifyHref: '/verify' },
} satisfies Meta<typeof SignInScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** The redirect is in flight. The button says where it went, and waits. */
export const Signing: Story = {
  args: { state: 'signing' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: new RegExp(PROVIDER) });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};

/**
 * The step-up, which is the same door asked again.
 *
 * An officer write needs a sign-in no older than ten minutes, so an officer who
 * has been reading for an hour meets this between the review and the apply. The
 * heading says what it is for and the draft is kept — a person who loses their
 * work to a re-authentication learns to keep the console open and signed in,
 * which is the opposite of what the rule is for.
 */
export const StepUp: Story = {
  args: { state: 'stepUp' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.signIn.stepUp.title)).toBeInTheDocument();
  },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/**
 * Signed in, and this organization's console has no role for the account.
 *
 * The one failure that is somebody's job to fix, and the screen names whose:
 * a privacy officer, in the identity provider, not here.
 */
export const NoRole: Story = {
  args: { state: 'noRole' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.signIn.errors.noRole.title)).toBeInTheDocument();
    // The public half is still offered: it does not depend on an identity.
    await expect(canvas.getByRole('link', { name: operator.signIn.publicAction })).toHaveAttribute('href', '/verify');
  },
};

/** The node could not reach the provider, so it will not let anybody in. */
export const Unreachable: Story = {
  args: { state: 'unreachable' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** A token came back and did not pass the node's own checks. */
export const Rejected: Story = {
  args: { state: 'rejected' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <SignInScreen {...args} />
    </Stage>
  ),
};
