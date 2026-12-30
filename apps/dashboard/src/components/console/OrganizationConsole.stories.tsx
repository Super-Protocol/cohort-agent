import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { product } from '../../copy/product';
import { boundarySlots, peerRows, policyFiles, sessions } from '../../fixtures/product';
import { clinic, longTextClinic } from '../../fixtures/session';
import { OrganizationConsole } from './OrganizationConsole';

function Stage({
  children,
  width = 1920,
  height = 1080,
}: {
  children: React.ReactNode;
  width?: number;
  height?: number;
}) {
  return (
    <div style={{ width, height }} className="overflow-hidden rounded-xl border border-border">
      {children}
    </div>
  );
}

const meta = {
  title: 'Console/Organization console',
  component: OrganizationConsole,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: ['Boundary', 'ReadOnly', 'Sessions', 'Laptop1440', 'LongText', 'OfficerRules', 'NoBoundary'],
    },
    docs: {
      description: {
        component:
          'The screen an organization’s own people live in. It answers one question — what may our agent do, and with whom — and the boundary page answers it twice over: once as a sentence anybody can read, once as the signed Cedar beside it.',
      },
    },
  },
  args: {
    organization: clinic,
    slots: boundarySlots,
    source: policyFiles,
    peers: peerRows,
  },
} satisfies Meta<typeof OrganizationConsole>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Boundary: Story = {
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/** The longest organization name and officer title that have to fit. */
export const LongText: Story = {
  args: { organization: longTextClinic },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/**
 * The boundary as a deployment shows it (SUP-1312).
 *
 * There is no write path in the node, so the console does not draw one: the
 * sentence is rendered as the signed set gave it, and the two actions that would
 * write say where the writing happens. A console that could edit the sentence
 * would be claiming the authority the signature exists to deny.
 */
export const ReadOnly: Story = {
  args: {
    editable: false,
    proposeNote: product.console.proposeNote,
    downloadNote: product.console.downloadNote,
    hrefs: { home: '/', sessions: '/sessions', receipts: '/receipts' },
  },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
  /**
   * The notes land where they are about (SUP-1335).
   *
   * This story is the product's own props, and the card under "what changed in
   * this version" once rendered the download note instead — a card that
   * contradicted its heading on every deployment while the stories that left
   * `downloadNote` out looked right. The note about the download belongs to the
   * download button, and nowhere else.
   */
  play: async ({ canvas }) => {
    const card = canvas.getByText(product.console.changedTitle).parentElement;
    await expect(card).toHaveTextContent(product.console.changedNote);
    await expect(card).not.toHaveTextContent(product.console.downloadNote);
    await expect(canvas.getByRole('button', { name: product.console.downloadSet })).toHaveAttribute(
      'title',
      product.console.downloadNote,
    );
  },
};

/** The other page behind the same chrome: the sessions this organization was in. */
export const Sessions: Story = {
  args: { view: 'sessions', sessions, hrefs: { home: '/', boundary: '/console', receipts: '/receipts' } },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/**
 * A boundary this screen has no sentence for (SUP-1312).
 *
 * The node loaded a signed set — its rules are right there — and simply did not
 * serve the sentence's own values. The officer's `@summary` lines are what it
 * did serve, so they are what is shown: "no boundary loaded" would be the
 * screen saying something false about a node that has one.
 */
export const OfficerRules: Story = {
  args: { slots: [], source: [], editable: false },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/** No signed set loaded at all: a node serves nothing before one is. */
export const NoBoundary: Story = {
  args: { organization: { ...clinic, rules: undefined }, slots: [], source: [], editable: false },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};
