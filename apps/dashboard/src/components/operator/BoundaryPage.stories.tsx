import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  cedarText,
  draftChanged,
  draftTwoChanges,
  draftUnchanged,
  HASH_NOW,
  officer,
  operatorIdentity,
  PROVIDER,
  policyFiles,
  preview,
  previewInvalid,
  previewQuiet,
  previewUnchanged,
  staleAuthOfficer,
  staleSummaries,
  viewer,
} from '../../fixtures/operator';
import { boundarySlots } from '../../fixtures/product';
import { closesLine } from '../../lib/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { BoundaryPage } from './BoundaryPage';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { Pending } from './Pending';

/**
 * The flow this release exists for, stage by stage.
 *
 * Read them in the order of the review: `Applied` is what a person arrives at,
 * `Draft` is what they type, `Review` is what the node compiled and what they are
 * about to apply, `Signed` is the receipt, and the three refusals are what
 * happens when it does not work. No two of them look alike, which is the whole
 * requirement: the one thing that must never be ambiguous on this screen is
 * whether what is on it is in force.
 */
const SCROLLS = ['main', operator.boundary.review.cedar, 'The rule as the engine sees it'];

const meta = {
  title: 'Operator console/Boundary',
  component: BoundaryPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Applied',
        'Draft',
        'DraftChoices',
        'DraftFloor',
        'DraftSummaries',
        'Review',
        'Signing',
        'Signed',
        'Invalid',
        'RefusedStale',
        'RefusedExpired',
        'Advanced',
        'Unrecognised',
        'NotEditable',
        'Anchored',
        'AsOperator',
        'AsViewer',
        'StepUp',
        'Laptop1440',
        'ReviewLaptop1440',
      ],
    },
    docs: {
      description: {
        component:
          'The sentence an officer changes and the node signs. The Cedar the sentence compiles to is beside it and updates with the draft; the confirmation is the page itself rather than a dialog, because the thing being confirmed is the diff and a modal would cover it.',
      },
    },
  },
  args: {
    identity: officer,
    slots: boundarySlots,
    source: policyFiles,
    appliedBy: 'M. Halvorsen',
    appliedWhen: '27 Dec 2026, 09:14 UTC',
    issuer: PROVIDER,
    appliedHash: HASH_NOW,
    generation: 4,
  },
} satisfies Meta<typeof BoundaryPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** What an officer arrives at: the applied sentence, and the one control. */
export const Applied: Story = {
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    /* ADR-010 §2.6's wording, on the screen, in those words. */
    await expect(context.canvas.getByText(/Applied by M\. Halvorsen · signed by the node/)).toBeInTheDocument();
    /* The applied stages are the only ones that keep the applied chip. */
    await expect(context.canvas.getByText(operator.boundary.applied)).toBeInTheDocument();
    await expect(context.canvas.getByText(`Authorized through ${PROVIDER}`)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
};

/**
 * Generation 0: the set in the signed pack, which nobody applied through this
 * console. It is the anchor the whole chain hangs from, so it says so rather
 * than naming an actor it has not got.
 */
export const Anchored: Story = {
  args: { generation: 0, anchored: true, appliedBy: 'c1b84e2079a6', appliedWhen: undefined, issuer: undefined },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/**
 * Nothing moved yet, and the aside says the same thing the sentence does.
 *
 * The preview is `previewUnchanged`: the node compiles whatever is in the
 * sentence, so a sentence nobody has touched compiles to the set already
 * running. Pairing "Nothing has moved yet" with a four-line diff was the frame
 * contradicting itself (review item 2).
 */
export const Draft: Story = {
  args: { stage: 'draft', draft: draftUnchanged, preview: previewUnchanged },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.boundary.draftReview })).toBeDisabled();
    await expect(canvas.getByText(operator.boundary.draftUnchanged)).toBeInTheDocument();
    await expect(canvas.getByText(operator.boundary.review.unchanged)).toBeInTheDocument();
    /* The header says what the reader is looking at, and it is not `Applied`. */
    await expect(canvas.getByText(operator.boundary.stageChip.draft ?? '')).toBeInTheDocument();
    await expect(canvas.queryByText(operator.boundary.applied)).toBeNull();
    /* And nothing on the frame claims the draft was approved by anybody. */
    await expect(canvas.queryByText('M. Halvorsen')).toBeNull();
  },
};

/**
 * The classes slot open, which is the one slot with a catalogue behind it.
 *
 * Its value is a **list**, so a choice adds or drops a member rather than
 * replacing the value, and `aria-pressed` says whether that class is in the
 * boundary — the question a reader of the sentence is actually asking. The
 * catalogue is the one the officer's signed entity set declares; nothing here can
 * name a class that set does not have, and the node refuses one by name.
 */
export const DraftChoices: Story = {
  args: { stage: 'draft', draft: draftTwoChanges, preview, openSlot: 'classes' },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByRole('button', { name: 'diagnosis' })).toHaveAttribute('aria-pressed', 'true');
    /* Switched off: it is in the catalogue and not in the draft's own list. */
    await expect(context.canvas.getByRole('button', { name: 'demographics' })).toHaveAttribute('aria-pressed', 'false');
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/**
 * The floor open, which is a field and not a list (SUP-1400).
 *
 * Nothing in the signed set bounds it: the compiler takes any whole number of at
 * least one, and what is too low is the officer's judgement to make. Five round
 * numbers in a list here would be this screen inventing a constraint the boundary
 * does not have, and an officer who needs 12 would have to edit the files and
 * re-sign to get it.
 */
export const DraftFloor: Story = {
  args: { stage: 'draft', draft: draftChanged, preview, openSlot: 'minimum' },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByLabelText(operator.boundary.numberTitle)).toHaveValue(25);
    /* The applied value is struck through in the change line under the sentence. */
    await expect(context.canvas.getByText('10')).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/** Two slots at once, which is what the change line under the sentence has to fit. */
export const DraftTwoChanges: Story = {
  args: { stage: 'draft', draft: draftTwoChanges, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/**
 * What the officer is about to apply.
 *
 * Five facts and the button last: what it will say, what hash peers will see,
 * what that means for them, what it closes, and whose authority the receipt
 * carries. The diff is beside all of it and stays beside it — that is why this is
 * the page and not a dialog.
 */
export const Review: Story = {
  args: { stage: 'review', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    /* The consequence, counted by the node, is the first thing in the panel. */
    await expect(
      context.canvas.getByText(
        closesLine(preview.wouldClose, operator.boundary.review.closesCounted, operator.boundary.review.closesNothing),
      ),
    ).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.boundary.review.peersNote)).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.boundary.review.closesNote)).toBeInTheDocument();
    /* The officer applies; the node signs. The button may only say the first. */
    await expect(context.canvas.getByRole('button', { name: operator.boundary.review.apply })).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.boundary.review.applyNote)).toBeInTheDocument();
    await expect(context.canvas.queryByText(operator.boundary.applied)).toBeNull();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/**
 * The same review on a node where nothing is agreed and nothing is running.
 *
 * The count of none is a sentence — *nothing is open with any peer right now, so
 * applying closes nothing* — because two zeroes on a confirmation screen are a
 * reader doing arithmetic at the moment they are deciding something.
 */
export const ReviewQuiet: Story = {
  args: { stage: 'review', draft: draftChanged, preview: previewQuiet },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.boundary.review.closesNothing)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/**
 * The console while the node is answering.
 *
 * The shell is already there — a person who clicked `Boundary` is on the
 * boundary page — and what is missing says what it is waiting for. The bars do
 * not creep towards an end nobody knows; they breathe, and a reader who asked
 * for reduced motion gets none of it.
 */
export const Loading: Story = {
  render: () => (
    <Stage>
      <ConsoleMain>
        <PageHead title={operator.boundary.title} lede={operator.boundary.lede} />
        <Pending label={operator.loading.boundary} lines={4} />
        <p className="text-sm text-muted-foreground">{operator.loading.note}</p>
      </ConsoleMain>
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.loading.boundary)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

export const ReviewLaptop1440: Story = {
  args: { stage: 'review', draft: draftChanged, preview },
  render: (args) => (
    <Stage width={1440} height={900}>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
};

/** The node is signing, inside the perimeter, on this person's authorization. */
export const Signing: Story = {
  args: { stage: 'signing', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/** It did, and the change is named by its receipt. */
export const Signed: Story = {
  args: {
    stage: 'signed',
    generation: 5,
    receiptSpanId: '0f2a91c4',
    receiptHref: '/receipts',
    historyHref: '/console/history',
  },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/This change is receipt 0f2a91c4/)).toBeInTheDocument();
  },
};

/**
 * It compiled and the schema check refused it.
 *
 * No hash on the right of the arrow, because the node computes the hash *after*
 * it validates: a number there would be one no peer will ever see. The
 * validator's own message is rendered verbatim — a paraphrase of a parser error
 * would be this screen's guess at it.
 */
export const Invalid: Story = {
  args: { stage: 'invalid', draft: draftChanged, preview: previewInvalid },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('alert')).toHaveTextContent(operator.boundary.invalid.title);
  },
};

/** Somebody else applied a change while this draft was open. */
export const RefusedStale: Story = {
  args: { stage: 'refused', refusal: 'stale', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/** The sign-in expired between the review and the apply. */
export const RefusedExpired: Story = {
  args: { stage: 'refused', refusal: 'expired', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/** The write failed half-way, and the previous set is still in force. */
export const RefusedFailed: Story = {
  args: { stage: 'refused', refusal: 'failed', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
};

/** The Cedar text, edited directly, through the same compile and the same check. */
export const Advanced: Story = {
  args: { stage: 'advanced', cedarText, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText(operator.boundary.advanced.label)).toBeInTheDocument();
  },
};

/**
 * A set outside the shapes the sentence can describe (ADR-010 Q19).
 *
 * The answer this design takes: shown read-only, never silently rewritten. A
 * console that reshaped a hand-written rule into its own template would produce a
 * sentence that is true of a set nobody signed.
 */
export const Unrecognised: Story = {
  args: { stage: 'unrecognised', slots: [] },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.boundary.unrecognised.howNote)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/** An operator reads the boundary and gets no control and a reason. */
export const AsOperator: Story = {
  args: { identity: operatorIdentity },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: operator.boundary.edit })).toBeNull();
    await expect(canvas.getByText(/signed in as operator/)).toBeInTheDocument();
  },
};

/** So does a viewer, and the note names the role they actually have. */
export const AsViewer: Story = {
  args: { identity: viewer },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/signed in as viewer/)).toBeInTheDocument();
  },
};

/** An officer whose authentication is older than ten minutes, at the review. */
export const StepUp: Story = {
  args: { identity: staleAuthOfficer, stage: 'review', draft: draftChanged, preview },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.boundary.review.apply })).toBeDisabled();
    await expect(canvas.getByText(operator.session.stepUpTitle)).toBeInTheDocument();
  },
};

/**
 * The readings this change made stale, offered as fields (ADR-010 §2.2).
 *
 * `@summary` is inside the Cedar AST, so the line travels under the same meaning
 * hash as the rule it describes — which is why the node refuses to write one and
 * refuses an apply that leaves one out. Raising the floor leaves two rules saying
 * *for groups of at least 10 people*, and the officer is the only one who may say
 * what they now read as.
 */
export const DraftSummaries: Story = {
  args: { stage: 'draft', draft: draftChanged, preview, summaries: staleSummaries },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.boundary.summaries.title)).toBeInTheDocument();
    /* Only the rules whose reading names the old value: two of the six. */
    await expect(context.canvas.getAllByRole('textbox')).toHaveLength(2);
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/**
 * A boundary with a sentence to read that this console does not change.
 *
 * Two deployments reach it and the node's own document does not tell them apart:
 * a set whose rules are outside the shapes the sentence has slots for, and a node
 * keeping no applied state at all. So the officer's control is not drawn and the
 * way to change either set is named instead — the same answer `Unrecognised`
 * gives for a set with no sentence.
 */
export const NotEditable: Story = {
  args: { editable: false },
  render: (args) => (
    <Stage>
      <BoundaryPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.queryByRole('button', { name: operator.boundary.edit })).toBeNull();
    await expect(context.canvas.getByText(operator.boundary.readOnly.note)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};
