import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { product } from '../../copy/product';
import { boundarySlots, peerRows, policyFiles, sessions } from '../../fixtures/product';
import { clinic, longTextClinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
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
    /* The frame the composition has to fit in, and what `expectNothingCropped`
       measures against: it hides what does not fit, the way a camera and a
       laptop screen both do. */
    <div data-testid="frame" style={{ width, height }} className="overflow-hidden rounded-xl border border-border">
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
      order: [
        'Boundary',
        'ReadOnly',
        'EveryPage',
        'Sessions',
        'Laptop1440',
        'ReadOnlyLaptop1440',
        'LongText',
        'OfficerRules',
        'NoBoundary',
      ],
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

/* The page scrolls, and so does the signed set: `boundary.cedar` is sixty lines
   and no frame holds it. What neither may do is scroll sideways, and what the
   pane may not do is end mid-policy with nothing on the screen saying so. */
const SCROLLS = ['main', product.console.sourceTitle];

export const Boundary: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Stage width={1440} height={900}>
      <OrganizationConsole {...args} />
    </Stage>
  ),
};

/**
 * The deployment's own props at the laptop height (SUP-1344).
 *
 * Two of the three notes land in columns that were already full: one under the
 * boundary sentence and one at the foot of the policy aside. Both columns
 * scroll — these screens are documents — and the aside's policy text is what
 * gives way, which is the half of that aside a reader can also reach whole in
 * the signed set itself.
 */
export const ReadOnlyLaptop1440: Story = {
  args: {
    editable: false,
    proposeNote: product.console.proposeNote,
    downloadNote: product.console.downloadNote,
    hrefs: { home: '/', sessions: '/sessions', receipts: '/receipts' },
  },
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
 *
 * This is the story to read for SUP-1344: it is the props a deployment passes,
 * and so it is the one that has to hold the rule — an action this deployment
 * cannot perform is not drawn as a button, and its reason is on the frame.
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
   * The notes land where they are about (SUP-1335), and they land **on the
   * frame** (SUP-1344).
   *
   * This story is the product's own props, and the card under "what changed in
   * this version" once rendered the download note instead — a card that
   * contradicted its heading on every deployment while the stories that left
   * `downloadNote` out looked right. The three actions those notes belong to
   * then carried them in a native `title`, which is a reason nobody reading a
   * screenshot, a video frame or a touch device ever saw.
   */
  play: async ({ canvas }) => {
    const card = canvas.getByText(product.console.changedTitle).parentElement;
    await expect(card).toHaveTextContent(product.console.changedNote);
    await expect(card).not.toHaveTextContent(product.console.downloadNote);

    // Each note is text a reader can read, under a heading that names what it
    // is about.
    const change = canvas.getByText(product.console.changeTitle).parentElement;
    await expect(change).toHaveTextContent(product.console.proposeNote);
    const set = canvas.getByText(product.console.setTitle).parentElement;
    await expect(set).toHaveTextContent(product.console.downloadNote);

    // And none of the three is drawn as a control that does nothing.
    for (const label of [product.console.proposeChange, product.console.changeHistory, product.console.downloadSet]) {
      await expect(canvas.queryByRole('button', { name: label })).toBeNull();
    }

    // Every nav item on screen goes somewhere, except the page we are on.
    for (const link of canvas.getAllByRole('link')) {
      await expect(link).toHaveAttribute('href');
    }
    await expect(canvas.queryByText(product.console.nav.overview)).toBeNull();
    await expect(canvas.queryByText(product.console.nav.versions)).toBeNull();
    await expect(canvas.queryByText(product.console.nav.peers)).toBeNull();
    await expect(canvas.queryByText(product.console.nav.passports)).toBeNull();
  },
};

/**
 * The full nav of the design, which is a deployment that serves every page.
 *
 * An item is drawn because it has somewhere to go, so this story is what the
 * console looks like when all seven do — the design of record (SUP-1309), and
 * the shape the deployment grows into one page at a time.
 */
export const EveryPage: Story = {
  args: {
    editable: false,
    hrefs: {
      home: '/',
      overview: '/overview',
      boundary: '/console',
      versions: '/versions',
      peers: '/peers',
      sessions: '/sessions',
      receipts: '/receipts',
      passports: '/passports',
    },
  },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    for (const item of ['overview', 'versions', 'peers', 'sessions', 'receipts', 'passports'] as const) {
      await expect(canvas.getByRole('link', { name: product.console.nav[item] })).toBeInTheDocument();
    }
  },
};

/**
 * The other page behind the same chrome: the sessions this organization was in.
 *
 * The first row is the session this deployment holds, so it opens; the two
 * before it are sessions it no longer has a room for, and they stay rows rather
 * than becoming links to a page that would have to invent one (SUP-1344).
 */
export const Sessions: Story = {
  args: {
    view: 'sessions',
    sessions,
    sessionHrefs: { [sessions[0]?.id ?? '']: '/' },
    hrefs: { home: '/', boundary: '/console', receipts: '/receipts' },
  },
  render: (args) => (
    <Stage>
      <OrganizationConsole {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    const open = canvas.getByRole('link', { name: new RegExp(product.console.openSession) });
    await expect(open).toHaveAttribute('href', '/');
    await expect(canvas.getAllByRole('link', { name: new RegExp(product.console.openSession) })).toHaveLength(1);
  },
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
