import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, within } from 'storybook/test';
import { product } from '../../copy/product';
import { receiptGroups, retriedSessionReceipts, verifyChecks, verifyChecksIncomplete } from '../../fixtures/product';
import { fill, receiptGroupsOf, verifyClaimOf } from '../../lib/product/compose';
import { expectNothingCropped } from '../../test/narrow';
import { LoadReport } from './LoadReport';
import { ReceiptsScreen } from './ReceiptsScreen';

/**
 * What `verify --json` puts in `trustAnchor`: the **directory** `--trust` was given,
 * on the machine the run happened on. Never a digest — a story that supplied one is
 * how `/home/de` reached a screenshot (SUP-1336).
 */
const ANCHOR = '/home/auditor/cohort-agent/recordings/2026-12-28/anchor';

/**
 * Every key and every value is inside its own cell, and the anchor still names the
 * anchor.
 *
 * Both halves of SUP-1336 were a value drawn outside the box it was given: a receipt
 * key wider than its column laid out over the value beside it, and the anchor cut to
 * eight leading characters. `scrollWidth <= clientWidth` is the first; the anchor
 * keeping the end of its path is the second.
 */
async function expectLegibleValues({ canvasElement }: { canvasElement: HTMLElement }) {
  const cells = canvasElement.querySelectorAll<HTMLElement>('dt, dd');
  expect(cells.length).toBeGreaterThan(0);
  for (const cell of cells) {
    expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth);
  }
  const anchors = [...canvasElement.querySelectorAll<HTMLElement>(`button[title="${ANCHOR}"] code`)];
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of anchors) {
    expect(anchor.textContent?.endsWith('/anchor')).toBe(true);
  }
}

/**
 * The session the two live states are of, as `LiveReceipts` hands it over: the
 * node's own session id and the organizations its published bundle carries.
 */
const SESSION = { sessionId: 's-cohort', participants: ['clinic'], startedAt: '2026-12-28T20:36:00.000Z' };

/** The same session once the node has served an end for it. */
const ENDED = {
  id: 's-cohort',
  participants: ['Clinic', 'Pharma'],
  end: 'range' as const,
  outcomes: { admitted: 2, declined: 1, blocked: 1 },
  startedAt: '2026-12-28T20:34:08.000Z',
  endedAt: '2026-12-28T20:41:50.000Z',
  // A session that reached its end holds nothing open, and was stoppable while it
  // ran — `stoppedAt` is what would say an operator ended it (ADR-010 §5.1).
  open: { agreements: 0, gateSessions: 0 },
  stoppable: true,
};

/** The row both `PolicyEvaluate` stories read, as `fixtures/product.ts` carries it. */
const EVALUATION_ID = { label: 'cohort.evaluation.id', value: 'clinic:responder:0' };

/**
 * The value under `cohort.evaluation.id` is the one the receipt carries, whole.
 *
 * It is the value SUP-1349 was about: a key ending in `id` had its value read as
 * `sha256:`-style framing plus a hash, so `clinic:responder:0` lost the
 * organization that ran the evaluation and the twelve characters left were grouped
 * in fours. A reader checks this cell against `spans/clinic.otlp.json`, so a cell
 * that is not character-for-character the signed value is the whole defect.
 */
async function expectEvaluationIdWhole({ canvasElement }: { canvasElement: HTMLElement }) {
  const key = [...canvasElement.querySelectorAll<HTMLElement>('dt')].find(
    (cell) => cell.textContent === EVALUATION_ID.label,
  );
  expect(key).toBeDefined();
  expect(key?.nextElementSibling?.textContent).toBe(EVALUATION_ID.value);
}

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
  title: 'Receipts/Receipts and verify',
  component: ReceiptsScreen,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Verified',
        'Deployed',
        'Incomplete',
        'PolicyEvaluate',
        'PolicyEvaluateLaptop1440',
        'SessionRunning',
        'SessionEnded',
        'SessionEndedLaptop1440',
        'RetriedRefusals',
        'RetriedRefusalsLaptop1440',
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
    anchorNote: '68 receipts · 5 nodes · session opened 20:39 UTC',
    pinnedNote: 'pinned 26 Dec, before the session opened',
    checks: verifyChecks,
    groups: receiptGroups,
    selectedId: 's6',
  },
} satisfies Meta<typeof ReceiptsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/* The three panes on this screen whose length is the run's and not the design's:
   every receipt the session wrote, the one that is open, and the checks column —
   ten steps and, in a deployment, up to three notes under them (#67). Each of
   them draws a shade where it continues, which is what the assertion checks. */
const SCROLLS = [product.receipts.spansTitle, product.receipts.selected, product.receipts.checksTitle];

export const Verified: Story = {
  play: (context) => expectNothingCropped({ ...context, scrolls: SCROLLS }),
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
};

/**
 * The screen as a deployment serves it (SUP-1344).
 *
 * `LiveReceipts` passes both notes, and until now no story did — so the two
 * header actions were storied in the one shape a deployment never renders them
 * in. Neither action can happen here: `verify` runs on a machine that was not
 * part of the session, and the bundle is served by the node. So neither is drawn
 * as a button, and both reasons are text under the checks.
 */
export const Deployed: Story = {
  args: {
    rerunNote: product.receipts.rerunNote,
    downloadNote: product.receipts.downloadNote,
    transcriptHref: '/receipts/transcript',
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

/**
 * The receipt that is on screen for most of the trail: `handshake.policy.evaluate`,
 * whose `cohort.cedar.*` keys are the longest the product has. At both widths,
 * because the one they were drawn over the value at was the narrower (SUP-1336).
 * The keys stay verbatim — a reader lines them up against the signed bytes, so the
 * screen may wrap one but may never shorten one.
 */
export const PolicyEvaluate: Story = {
  args: { selectedId: 's5' },
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectLegibleValues(context);
    await expectEvaluationIdWhole(context);
  },
};

/** The same receipt in the narrower of the two widths, which is where it broke. */
export const PolicyEvaluateLaptop1440: Story = {
  args: { selectedId: 's5' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectLegibleValues(context);
    await expectEvaluationIdWhole(context);
  },
};

export const Laptop1440: Story = {
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectLegibleValues(context);
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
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
  args: { rerunNote: product.receipts.rerunNote, downloadNote: product.receipts.downloadNote },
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
 * A live node mid-session: the state that used to read "No verify run yet".
 *
 * The receipt list on this screen was filling up in front of the reader while the
 * banner over it said nothing had happened — in a film whose whole claim is
 * *verify it yourself*, the one frame that reads as a product that cannot
 * (SUP-1355, raised by Denis). What is there instead is the session's own state in
 * the present tense, with the count that is the list beside it, and every seal
 * still grey: a node writing a receipt is a claim.
 */
const RUNNING = {
  verdict: undefined,
  anchor: undefined,
  anchorNote: undefined,
  pinnedNote: undefined,
  checks: [],
  claim: verifyClaimOf(47, [], 's-cohort', '2026-12-28T20:39:04.000Z'),
  rerunNote: product.receipts.rerunNote,
  downloadNote: product.receipts.downloadNote,
  load: <LoadReport session={SESSION} loaded={false} onLoad={() => {}} onClear={() => {}} />,
} satisfies Partial<React.ComponentProps<typeof ReceiptsScreen>>;

export const SessionRunning: Story = {
  args: RUNNING,
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
    // Never the empty state, and never a verdict either.
    await expect(canvas.queryByText(product.receipts.noRun)).toBeNull();
    for (const word of [product.receipts.verdict.verified, product.receipts.verdict.notVerified]) {
      await expect(canvas.queryByRole('heading', { name: word })).toBeNull();
    }
    // The banner owns the sentence and the header owns the bundle's facts: the
    // same shape it has under a verdict, and never the H1 a second time
    // (Design Engineer, 2026-12-30).
    await expect(canvas.getByRole('heading', { level: 1 })).toHaveTextContent('47 receipts written so far');
    await expect(canvas.getAllByText(/47 receipts written so far/).length).toBe(1);
    await expect(canvas.getByText('47 receipts · session opened 20:39 UTC')).toBeInTheDocument();
    // And the one thing the reader can do about it, where the actions are.
    await expect(canvas.getByRole('button', { name: product.receipts.load.action })).toBeInTheDocument();
  },
};

/**
 * The same screen after the session, which is when loading a report is the point.
 *
 * The sentence names the action rather than an absence: the run happened on
 * another machine and its report is a file, so the reader loads it here and the
 * screen becomes its verdict — no redeploy between the session ending and the
 * proof being on screen, which is what `COHORT_VERIFY_REPORT_PATH` used to demand.
 */
const ENDED_ARGS = {
  ...RUNNING,
  claim: verifyClaimOf(68, [ENDED], 's-cohort', '2026-12-28T20:34:08.000Z'),
} satisfies Partial<React.ComponentProps<typeof ReceiptsScreen>>;

export const SessionEnded: Story = {
  args: ENDED_ARGS,
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
    await expect(canvas.queryByText(product.receipts.noRun)).toBeNull();
    await expect(canvas.getByRole('heading', { level: 1 })).toHaveTextContent('68 receipts written');
    await expect(canvas.getByText('68 receipts · session opened 20:34 UTC')).toBeInTheDocument();
    /* The three notes sit under the checks card rather than at the floor of the
       column with 550px of nothing above them (Design Engineer, 2026-12-30):
       with no run, the stack ends well before the column does. */
    const notes = canvas.getByText(product.receipts.notCheckedTitle).closest('div');
    const column = canvas.getByLabelText(product.receipts.checksTitle);
    const gap = column.getBoundingClientRect().bottom - (notes?.getBoundingClientRect().bottom ?? 0);
    await expect(gap).toBeGreaterThan(100);
  },
};

/**
 * The claim state at the narrower width, where the header is the tightest.
 *
 * `Load a verify report` joined the `ml-auto` cluster beside `Raw transcript`
 * and the two notes' own actions, and at `@max-stage/screen` the header is
 * `h-16 px-5` — so the state SUP-1355 added is the one most likely to push a
 * header line past the frame (CTO, 2026-12-30). Same contract as `Laptop1440`:
 * nothing cropped, nothing outside the frame, nothing over anything else.
 */
export const SessionEndedLaptop1440: Story = {
  args: ENDED_ARGS,
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
    // The action is on the frame at this width too, not folded away.
    await expect(context.canvas.getByRole('button', { name: product.receipts.load.action })).toBeInTheDocument();
  },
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

/**
 * The handshakes of the recorded session, retries and all (SUP-1363).
 *
 * Six `BLOCKED` rows against a laboratory that is ADMITTED one row below them,
 * and three against one whose asking ended at the version check — the screen the
 * film opened on. Every receipt still has its row, and two facts off the receipts
 * make the sequence legible: where each refusal stopped, and, on the ones that
 * were superseded, that they were asked again and what the asking ended in.
 */
const RETRIED = {
  groups: receiptGroupsOf(retriedSessionReceipts, { self: 'Clinic', peers: [], spans: [] }),
  selectedId: 'r0-node',
} satisfies Partial<React.ComponentProps<typeof ReceiptsScreen>>;

/** Every superseded refusal says so, and the attempt that stood says nothing. */
async function expectRetriesLegible({ canvasElement }: { canvasElement: HTMLElement }) {
  const canvas = within(canvasElement);
  const admitted = fill(product.receipts.retried, { outcome: 'ADMITTED' });
  const blocked = fill(product.receipts.retried, { outcome: 'BLOCKED' });
  // Three attempts against Laboratory A and two against Laboratory C, each of
  // them two receipts, and every one of those receipts was asked again.
  await expect(canvas.getAllByText(admitted)).toHaveLength(6);
  await expect(canvas.getAllByText(blocked)).toHaveLength(4);
  await expect(canvas.getAllByText(product.receipts.stages['tls-pin'] as string)).toHaveLength(10);
  /* The attempt that stood, told apart by where it stopped — and both of its
     receipts unmarked, because the pair is one attempt and neither half of it
     was asked again (SUP-1363, CTO 2026-12-30). */
  const stood = canvas.getAllByText(product.receipts.stages.digest as string);
  await expect(stood).toHaveLength(2);
  for (const row of stood) {
    await expect(row.parentElement?.childElementCount).toBe(1);
  }
}

export const RetriedRefusals: Story = {
  args: RETRIED,
  render: (args) => (
    <Stage>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectRetriesLegible(context);
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
};

/**
 * The same rows at the laptop width, where the detail line truncates.
 *
 * Which is the reason the retry is a chip and not more of that line: the fact
 * that makes a run of identical refusals readable would be the first thing cut.
 */
export const RetriedRefusalsLaptop1440: Story = {
  args: RETRIED,
  render: (args) => (
    <Stage width={1440} height={900}>
      <ReceiptsScreen {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectRetriesLegible(context);
    await expectNothingCropped({ ...context, scrolls: SCROLLS });
  },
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
