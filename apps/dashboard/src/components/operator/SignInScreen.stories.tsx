import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { PROVIDER } from '../../fixtures/operator';
import { Stage } from '../../test/stage';
import { SignInScreen } from './SignInScreen';

/**
 * The one screen in front of the door, in every state a person can meet it in.
 *
 * The four failures are four screens because a person can act on each one, and
 * the person who can act is a different person each time: an account with no role
 * needs an officer in the identity provider, an unreachable provider needs nobody
 * (it is the node's own connection), a rejected token is the deployment's issuer
 * settings disagreeing with the provider's, and a deployment with no provider at
 * all is not broken — it is the pack flow ADR-010 §7.4 keeps.
 */
const meta = {
  title: 'Operator console/Sign in',
  component: SignInScreen,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'What this console is for, the way in, and what a person can still do without going in. The third is not a courtesy: the proofs, the receipts and verify are public by design, and a login page that implied they were not would be the first screen of the product saying the opposite of what the product is for.',
      },
    },
  },
  args: {
    organizationName: 'Clinic',
    provider: PROVIDER,
    verifyHref: '/receipts',
  },
} satisfies Meta<typeof SignInScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    /* The public pages are named on the way in, not behind it. */
    await expect(canvas.getByText(operator.signIn.publicTitle)).toBeInTheDocument();
  },
};

/** The browser has been sent to the provider and is waiting to come back. */
export const Signing: Story = {
  args: { state: 'signing' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** After `/auth/logout`: this browser and the provider both ended the session. */
export const SignedOut: Story = {
  args: { state: 'signedOut' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** The provider knows them; this organization's console has no role for them. */
export const NoRole: Story = {
  args: { state: 'noRole' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** The node could not reach the provider, so nobody gets in. */
export const ProviderUnreachable: Story = {
  args: { state: 'unreachable' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/** A token came back and did not pass the node's own checks. */
export const TokenRejected: Story = {
  args: { state: 'rejected' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
};

/**
 * The pack names no identity provider — which is not a failure (ADR-010 §7.4).
 *
 * The way on is the read-only console this deployment correctly serves, so it is
 * the one state whose action is a link rather than a retry. A deployment that
 * serves no console at all draws no action, which is the rule of SUP-1344 rather
 * than an exception to it.
 */
export const NoProvider: Story = {
  args: { state: 'noProvider', consoleHref: '/console' },
  render: (args) => (
    <Stage>
      <SignInScreen {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('link', { name: operator.signIn.errors.noProvider.action })).toHaveAttribute(
      'href',
      '/console',
    );
  },
};

/** The longest organization and provider names this screen has to hold. */
export const LongNames: Story = {
  args: {
    organizationName: 'Universitetssykehuset i Nord-Norge, Tromsø',
    provider: 'Universitetssykehuset identity provider',
  },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SignInScreen {...args} />
    </Stage>
  ),
};
