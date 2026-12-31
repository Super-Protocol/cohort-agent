import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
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

export const NarrowedForTheLab: Story = {
  /**
   * SPIFFE acts here: `iss`, `sub` and `aud` are workload identities and the
   * narrowing below is what a passport does with them (SUP-1387). The chip
   * carries its sentence as its accessible name, which is what makes it a fact
   * and not an acronym.
   */
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.standards.spiffe.what)).toBeInTheDocument();
  },
};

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
