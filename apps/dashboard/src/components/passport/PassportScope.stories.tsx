import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { passport, rootScope } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { PassportScope } from './PassportScope';

const meta = {
  title: 'Passport/PassportScope',
  component: PassportScope,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <div className="max-w-2xl">
          <Story />
        </div>
      </IdentifierProvider>
    ),
  ],
  args: { state: passport },
  parameters: {
    docs: {
      description: {
        component:
          'The delegated passport with the parent scope still visible: struck-through values and an arrow in the only direction the rule allows. Narrowing shown is worth more than narrowing asserted.',
      },
    },
  },
} satisfies Meta<typeof PassportScope>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NarrowedForTheLab: Story = {};

/** The first link in the chain: nothing to compare against yet. */
export const RootPassport: Story = {
  args: {
    state: {
      ...passport,
      depth: 0,
      parentScope: undefined,
      audience: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01',
      scope: rootScope,
    },
  },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
