import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { product } from '../../copy/product';
import { receiptGroups, verifyChecks, verifyChecksIncomplete } from '../../fixtures/product';
import { ReceiptsScreen } from './ReceiptsScreen';

const ANCHOR = 'sha256:4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63';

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
  title: 'Receipts/Receipts and verify',
  component: ReceiptsScreen,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Verified',
        'Deployed',
        'Incomplete',
        'NoVerifyRun',
        'Laptop1440',
        'DeployedLaptop1440',
        'NothingSelected',
        'NothingYet',
      ],
    },
    docs: {
      description: {
        component:
          'What an outsider can prove after the session is over: the ten checks in plain words, every receipt grouped by act, and one receipt’s attributes verbatim. The screen also states what verify does **not** check — a proof surface that only listed its successes would be the one place a reader could not tell how far the proof reaches.',
      },
    },
  },
  args: {
    verdict: 'VERIFIED',
    anchor: ANCHOR,
    anchorNote: '68 receipts · 5 nodes · 28 December 2026, 20:39–20:44 UTC',
    pinnedNote: 'pinned 26 Dec, before the session opened',
    checks: verifyChecks,
    groups: receiptGroups,
    selectedId: 's6',
  },
} satisfies Meta<typeof ReceiptsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Verified: Story = {
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  /**
   * The foot of the detail column, with nothing to do from it (SUP-1348).
   *
   * No `sessionHref`, so no link — and `Raw attributes` is gone for good, so
   * the column ends on what the receipt is worth. Two buttons stood here with
   * no handler between them until SUP-1348; this story is the one that would
   * have caught them, and did not, because a button is a button in a picture.
   */
  play: async ({ canvas }) => {
    await expect(canvas.queryByText(product.receipts.showInSession)).toBeNull();
    const worth = canvas.getByText(product.receipts.worthTitle).parentElement;
    await expect(worth).toHaveTextContent(product.receipts.worthNote);
    await expect(worth?.nextElementSibling).toBeNull();
  },
};

/**
 * The screen as a deployment serves it (SUP-1344).
 *
 * `LiveReceipts` passes both notes, and until now no story did — so the two
 * header actions were storied in the one shape a deployment never renders them
 * in. Neither action can happen here: `verify` runs on a machine that was not
 * part of the session, and the bundle is served by the node. So neither is drawn
 * as a button, and both reasons are text under the checks.
 *
 * It is also the props that put a destination under `Show in the session`
 * (SUP-1348): the receipts of this screen are one session's bundle, and
 * `sessionHref` is where that session opens.
 */
export const Deployed: Story = {
  args: {
    rerunNote: product.receipts.rerunNote,
    downloadNote: product.receipts.downloadNote,
    transcriptHref: '/receipts/transcript',
    sessionHref: '/',
  },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    const rerun = canvas.getByText(product.receipts.rerunTitle).parentElement;
    await expect(rerun).toHaveTextContent(product.receipts.rerunNote);
    const download = canvas.getByText(product.receipts.downloadTitle).parentElement;
    await expect(download).toHaveTextContent(product.receipts.downloadNote);

    for (const label of [product.receipts.verdict.rerun, product.receipts.verdict.download]) {
      await expect(canvas.queryByRole('button', { name: label })).toBeNull();
    }
    // The one header action a deployment does have goes somewhere.
    await expect(canvas.getByRole('link', { name: product.receipts.verdict.transcript })).toHaveAttribute(
      'href',
      '/receipts/transcript',
    );
    // And so does the one at the foot of the detail column (SUP-1348): the
    // session this receipt was written in.
    await expect(canvas.getByRole('link', { name: product.receipts.showInSession })).toHaveAttribute('href', '/');
    // Every control on the frame is a link or a receipt row; nothing is a
    // button that waits for a handler.
    for (const link of canvas.getAllByRole('link')) {
      await expect(link).toHaveAttribute('href');
    }
  },
};

/** A missing receipt: a claim that could not be checked either way. */
export const Incomplete: Story = {
  args: { verdict: 'INCOMPLETE', checks: verifyChecksIncomplete },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

/**
 * The deployment's own props at the laptop height (SUP-1344).
 *
 * The checks column carries the most on this screen — ten checks and three
 * notes — and it is the one that runs out of room first. It scrolls rather than
 * cropping, which is the rule this view has had since SUP-1309: these screens
 * are documents, and nothing is cut off without a way to reach it.
 */
export const DeployedLaptop1440: Story = {
  args: { rerunNote: product.receipts.rerunNote, downloadNote: product.receipts.downloadNote, sessionHref: '/' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

/** Nothing selected: the detail column says what will fill it. */
export const NothingSelected: Story = {
  args: { selectedId: 'none' },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

/**
 * Every receipt, and no verdict (SUP-1312).
 *
 * Verify runs on a machine that was not part of the session, so a session can
 * hold every receipt it will ever hold and still have no verdict. The receipts
 * are shown either way and the banner says which of the two this is — the one
 * thing this screen must never do is draw a verdict nobody produced.
 */
export const NoVerifyRun: Story = {
  args: { verdict: undefined, anchor: undefined, anchorNote: undefined, pinnedNote: undefined, checks: [] },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

/** A session before its first receipt: three columns, three absences, no blanks. */
export const NothingYet: Story = {
  args: { verdict: undefined, anchor: undefined, anchorNote: undefined, pinnedNote: undefined, checks: [], groups: [] },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};
