import type { Meta, StoryObj } from '@storybook/nextjs-vite';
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
    review: { order: ['Verified', 'Incomplete', 'NoVerifyRun', 'Laptop1440', 'NothingSelected', 'NothingYet'] },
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
