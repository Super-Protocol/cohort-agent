import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { HASH_NOW, officer, PROVIDER, policyFiles, viewer } from '../../fixtures/operator';
import { boundarySlots } from '../../fixtures/product';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { BoundaryPage } from './BoundaryPage';
import { ConsoleShell } from './ConsoleShell';

/**
 * The chrome every signed-in screen shares.
 *
 * It is the read-only console's chrome (SUP-1309) with one thing added and
 * nothing moved: the person who is signed in, their role, and the way out. An
 * operator who learned this console read-only should not have to learn where
 * anything is a second time.
 *
 * **The nav does not change with the role**, and that is deliberate: every role
 * may read every page, so a nav that hid pages would be hiding readable things
 * from somebody allowed to read them. What changes with the role is which
 * controls the page inside draws at all. What the nav *does* hide is a page this
 * deployment does not serve — the rule of SUP-1344, because a nav of dead links is
 * what made the first board read as a mock-up.
 */
const ALL = {
  home: '/',
  overview: '/console/overview',
  boundary: '/console',
  history: '/console/history',
  peers: '/console/peers',
  sources: '/console/sources',
  settings: '/console/settings',
  sessions: '/sessions',
  receipts: '/receipts',
  passports: '/console/passports',
};

const meta = {
  title: 'Operator console/Shell',
  component: ConsoleShell,
  parameters: {
    layout: 'fullscreen',
    review: { order: ['EveryPage', 'WhatThisDeploymentServes', 'AsViewer'] },
  },
  args: {
    identity: officer,
    organizationName: clinic.name,
    evidenceDigest: clinic.evidenceDigest,
    active: 'boundary' as const,
    hrefs: ALL,
    children: null,
  },
} satisfies Meta<typeof ConsoleShell>;

export default meta;
type Story = StoryObj<typeof meta>;

const page = (
  <BoundaryPage
    identity={officer}
    slots={boundarySlots}
    source={policyFiles}
    appliedBy="M. Halvorsen"
    appliedWhen="27 Dec 2026, 09:14 UTC"
    issuer={PROVIDER}
    appliedHash={HASH_NOW}
    generation={4}
  />
);

/** The design's full nav: what a deployment serving every page passes hrefs for. */
export const EveryPage: Story = {
  render: (args) => (
    <Stage>
      <ConsoleShell {...args}>{page}</ConsoleShell>
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.roles.officer.label)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main', 'The rule as the engine sees it'] });
  },
};

/**
 * Four pages, and the three the deployment does not serve are not drawn at all.
 */
export const WhatThisDeploymentServes: Story = {
  args: { hrefs: { home: '/', boundary: '/console', sessions: '/sessions', receipts: '/receipts' } },
  render: (args) => (
    <Stage>
      <ConsoleShell {...args}>{page}</ConsoleShell>
    </Stage>
  ),
  play: async ({ canvas }) => {
    for (const absent of [operator.nav.passports, operator.nav.peers, operator.nav.settings]) {
      await expect(canvas.queryByText(absent)).toBeNull();
    }
    await expect(canvas.getByRole('link', { name: operator.nav.sessions })).toHaveAttribute('href', '/sessions');
  },
};

/** A viewer's chrome is the same chrome, with a different word in the pill. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <ConsoleShell {...args}>
        <BoundaryPage
          identity={viewer}
          slots={boundarySlots}
          source={policyFiles}
          appliedBy="M. Halvorsen"
          appliedWhen="27 Dec 2026, 09:14 UTC"
          issuer={PROVIDER}
          appliedHash={HASH_NOW}
          generation={4}
        />
      </ConsoleShell>
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.roles.viewer.label)).toBeInTheDocument();
  },
};
