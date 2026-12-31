import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { product } from '../../copy/product';
import {
  changedSlots,
  consoleHrefs,
  draftSlots,
  HASH_NEXT,
  HASH_NOW,
  handWrittenSource,
  impact,
  impactNone,
  longNameOfficer,
  officer,
  operatorIdentity,
  preview,
  viewer,
} from '../../fixtures/operator';
import { boundarySlots, policyFiles } from '../../fixtures/product';
import { clinic } from '../../fixtures/session';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { BoundaryPage } from './BoundaryPage';
import { ConsoleMain, ConsoleShell, PageHead } from './ConsoleShell';
import { Pending } from './Pending';

/** The panes whose length is the data's and not the design's. */
const SCROLLS = ['main', product.console.sourceTitle, operator.boundary.review.cedar];

const meta = {
  title: 'Operator console/2 — Boundary',
  component: BoundaryPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Applied',
        'Draft',
        'Review',
        'Signing',
        'Signed',
        'RefusedStale',
        'Refused',
        'ReviewQuiet',
        'Viewer',
        'Operator',
        'Custom',
        'CustomViewer',
        'Loading',
        'Laptop1440',
      ],
    },
    docs: {
      description: {
        component:
          'The flow this release exists for. Six stages — applied, draft, review, signing, signed, refused — on one screen, and no two of them look alike. The confirmation is the page rather than a dialog, because the thing being confirmed is the diff.',
      },
    },
  },
  args: {
    identity: officer,
    impact,
    slots: boundarySlots,
    draft: changedSlots,
    preview,
    source: policyFiles,
    approvedBy: clinic.policyApprovedBy ?? '',
    appliedHash: HASH_NOW,
    appliedWhen: '27 Dec 2026, 09:14 UTC',
  },
} satisfies Meta<typeof BoundaryPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Frame({
  children,
  width,
  height,
  identity = officer,
  active = 'boundary' as const,
}: {
  children: React.ReactNode;
  width?: number;
  height?: number;
  identity?: typeof officer;
  active?: 'boundary';
}) {
  return (
    <Stage width={width} height={height}>
      <ConsoleShell
        identity={identity}
        organizationName={clinic.name}
        evidenceDigest={clinic.evidenceDigest}
        active={active}
        hrefs={consoleHrefs}
      >
        {children}
      </ConsoleShell>
    </Stage>
  );
}

/**
 * What the node is running, signed, with the one control the read-only console
 * was missing.
 */
export const Applied: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="applied" />
    </Frame>
  ),
};

/**
 * The officer has opened the sentence and the smallest group is open.
 *
 * The heading says what this is — a draft, not signed, not recorded — and the
 * line under the sentence says what changed, in the sentence's own words. The
 * aside is already the compiled preview, because the node compiles on every
 * change and the hash it would have is the point of looking.
 */
export const Draft: Story = {
  args: { openSlot: 'minimum' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.boundary.draftTitle)).toBeInTheDocument();
    // The open slot says it is open, and the list it opened is named by it.
    const slot = canvas.getByRole('button', { expanded: true });
    await expect(slot).toHaveAttribute('aria-controls');
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="draft" />
    </Frame>
  ),
};

/**
 * The confirmation, which is the page: what it will say, what hash peers will
 * see, what that means for them, and whose name the receipt will carry.
 */
export const Review: Story = {
  play: async (context) => {
    const { canvas } = context;
    // Both hashes are on the frame, and the new one is the node's answer.
    await expect(canvas.getAllByText(new RegExp(HASH_NOW.slice(0, 8)))[0]).toBeInTheDocument();
    await expect(canvas.getAllByText(new RegExp(HASH_NEXT.slice(0, 8)))[0]).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: operator.boundary.review.apply })).toBeEnabled();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="review" />
    </Frame>
  ),
};

/** The node is signing, inside the perimeter, on this officer's authorization. */
export const Signing: Story = {
  play: async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: operator.boundary.signing.step });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
    // Nothing offers to cancel a signature that is already being written.
    await expect(canvas.queryByRole('button', { name: operator.boundary.review.cancel })).toBeNull();
  },
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="signing" />
    </Frame>
  ),
};

/** It did. The sentence is the applied one again, and the receipt is one click away. */
export const Signed: Story = {
  args: { newVersion: 'v5', receiptHref: '/receipts', historyHref: '/console/versions' },
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="signed" slots={changedSlots} appliedHash={HASH_NEXT} />
    </Frame>
  ),
};

/**
 * The same review on a quiet node.
 *
 * A count of none has to read as a sentence too — "nothing is open with any peer
 * right now, so applying closes nothing" — because a `0` in that line would make
 * a reader work out what zero meant.
 */
export const ReviewQuiet: Story = {
  args: { impact: impactNone },
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="review" />
    </Frame>
  ),
};

/**
 * It did not, and nothing changed.
 *
 * The sign-in expired between the review and the apply — the one failure this
 * flow has that is nobody's mistake — and the screen says what is still running
 * before it says what to do about it.
 */
export const Refused: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="refused" />
    </Frame>
  ),
};

/**
 * The other refusal, and the one that will actually happen: two officers, one
 * sentence.
 *
 * The apply carries the hash the officer compiled against and the node refuses
 * it if that is no longer the hash in force (ADR-010 §2.2). The screen says what
 * happened, keeps the draft, and sends the officer to read the sentence that won
 * — rather than offering to apply over it.
 */
export const RefusedStale: Story = {
  args: { refused: 'stale' },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.boundary.refused.reasonStale)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} stage="refused" />
    </Frame>
  ),
};

/**
 * The same screen for a viewer: the sentence, read-only, and no control at all.
 *
 * Not a disabled button — an action this person cannot perform is not drawn as a
 * button, and the sentence that says whose it is stands where it would have been
 * (SUP-1344).
 */
export const Viewer: Story = {
  args: { identity: viewer },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.queryByRole('button', { name: operator.boundary.edit })).toBeNull();
    await expect(canvas.getByText(operator.boundary.editNoteViewer)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame identity={viewer}>
      <BoundaryPage {...args} stage="applied" />
    </Frame>
  ),
};

/** An operator may run sessions and may not change the rule they run under. */
export const Operator: Story = {
  args: { identity: operatorIdentity },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.boundary.edit })).toBeNull();
    await expect(canvas.getByText(operator.boundary.editNoteOperator)).toBeInTheDocument();
  },
  render: (args) => (
    <Frame identity={operatorIdentity}>
      <BoundaryPage {...args} stage="applied" />
    </Frame>
  ),
};

/**
 * The console while the node is answering.
 *
 * The shell is already there — a person who clicked `Boundary` is on the
 * boundary page — and what is missing says what it is waiting for. The bars do
 * not creep towards an end nobody knows; they breathe, and a reader who asked
 * for less motion gets none.
 */
export const Loading: Story = {
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.loading.boundary)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: () => (
    <Frame>
      <ConsoleMain>
        <PageHead title={operator.boundary.title} lede={operator.boundary.lede} />
        <Pending label={operator.loading.boundary} lines={4} />
        <p className="text-sm text-muted-foreground">{operator.loading.note}</p>
      </ConsoleMain>
    </Frame>
  ),
};

/**
 * A set an officer wrote by hand, outside the five shapes this console compiles
 * (Q19 of ADR-010).
 *
 * There is no sentence to render — inventing one would be the console claiming
 * it understood a rule it cannot write — so the Cedar is the content. Nobody
 * gets an edit control, whatever their role, and the screen says where a change
 * to this set happens instead: the officer edits the files and signs them, the
 * way this set arrived.
 */
export const Custom: Story = {
  args: { stage: 'custom', source: handWrittenSource, slots: [] },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.boundary.custom.title)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.boundary.edit })).toBeNull();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
  render: (args) => (
    <Frame>
      <BoundaryPage {...args} />
    </Frame>
  ),
};

/** The same set read by a viewer: the same page, because nobody may edit it. */
export const CustomViewer: Story = {
  args: { identity: viewer, stage: 'custom', source: handWrittenSource, slots: [] },
  render: (args) => (
    <Frame identity={viewer}>
      <BoundaryPage {...args} />
    </Frame>
  ),
};

/** The review, on the laptop the console is actually used on. */
export const Laptop1440: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Frame width={1440} height={900}>
      <BoundaryPage {...args} stage="review" />
    </Frame>
  ),
};

/** The longest name, role and provider that still have to fit the header. */
export const LongText: Story = {
  args: { identity: longNameOfficer, draft: draftSlots },
  render: (args) => (
    <Frame identity={longNameOfficer} width={1440} height={900}>
      <BoundaryPage {...args} stage="applied" />
    </Frame>
  ),
};
