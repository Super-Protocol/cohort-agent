import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import { product } from '../../copy/product';
import {
  eventsAt,
  eventsEarly,
  roomAnswer,
  roomAnswerSuppressed,
  roomExchange,
  roomLaboratories,
  roomLongText,
  roomOpening,
  roomOpeningSponsorArrived,
  roomOpeningWithPack,
  roomQuestion,
} from '../../fixtures/product';
import { expectNothingCropped } from '../../test/narrow';
import { SessionRoom } from './SessionRoom';

const TITLE = 'Cohort feasibility — brief BRF-0042';
const SUBTITLE = 'Session s-cohort · five organizations · opened 20:39:04 UTC';

/**
 * The frame is a fixed stage so that a reviewer sees the composition at the size
 * it is designed for. 1920 × 1080 is the recording; 1080 is also a desk screen.
 */
/**
 * The act header says both of its sentences, whole.
 *
 * They are the voice-over (SUP-1311): the header on screen and the narration
 * are one sentence rather than two descriptions of one picture. Half of the
 * second one is not a shorter voice-over, it is the wrong line — and at 1440
 * the row's `truncate` was cutting the longest of them (CTO, 2026-12-30).
 */
async function expectBothSentences({ canvasElement }: { canvasElement: HTMLElement }) {
  const lead = canvasElement.querySelector<HTMLElement>('h1');
  const tail = lead?.nextElementSibling as HTMLElement | null;
  expect(lead).not.toBeNull();
  expect(tail).not.toBeNull();
  for (const sentence of [lead, tail]) {
    expect(`${sentence?.textContent}: ${(sentence?.scrollWidth ?? 0) <= (sentence?.clientWidth ?? 0) + 1}`).toBe(
      `${sentence?.textContent}: true`,
    );
  }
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
  title: 'Session Room/Session Room',
  component: SessionRoom,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Opening',
        'OpeningWithThePack',
        'OpeningLaptop1440',
        'OpeningSponsorArrived',
        'Question',
        'Laboratories',
        'Exchange',
        'Answer',
        'Laptop1440',
        'Laptop1440Question',
        'Laptop1440Exchange',
        'Laptop1440Answer',
        'Suppressed',
        'LongText',
      ],
    },
    docs: {
      description: {
        component:
          'One organization’s view of one session. The node knows its own inside and every peer from the outside, so one perimeter is open and the rest are seen through their four checks, their channel and the envelopes that crossed. The act only changes the column widths — nothing unmounts between scenes.',
      },
    },
  },
  args: { title: TITLE, subtitle: SUBTITLE, elapsed: '02:23', running: true },
} satisfies Meta<typeof SessionRoom>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The agent's conclusion is on the frame, with its caveat.
 *
 * Asserted on every act after the one it arrives in, because the defect was that
 * it existed only in the `question` act: in a real run the agent concludes and
 * the first handshake starts in the same instant, so the sentence the storyboard
 * holds on for three seconds was caught in two of four sweep passes and was gone
 * from the finished room (SUP-1341). The sentence comes from the board's own
 * perimeter — the node's session state — and never from this file.
 */
const expectTheConclusion: NonNullable<Story['play']> = async ({ canvas, args }) => {
  const conclusion = args.board.perimeter?.agentConclusion ?? '';
  await expect(conclusion).not.toBe('');
  await expect(canvas.getByText(conclusion)).toBeVisible();
  await expect(canvas.getByText(product.agent.concluded)).toBeVisible();
  await expect(canvas.getByText(product.agent.conclusionCaveat)).toBeVisible();
};

/**
 * The left-hand column has given its width back: no sponsor is drawn, and the
 * node's own room starts at the left edge of the band.
 *
 * Asserted as geometry rather than as a class name, because what the issue is
 * about is where the frame starts — the opening act reached the camera with the
 * sponsor's column and its lane held open for an organization the node had not
 * met (`product-1-opening.png`, SUP-1334), and a node cannot know who is about
 * to ask it. The two assertions are the two halves of that: nothing is drawn in
 * the sponsor's place, and nothing is reserved there either.
 */
const expectNoSponsorColumn: NonNullable<Story['play']> = async ({ canvas }) => {
  /* `Perimeter` is the sponsor's tab and `Perimeter · live` the node's own, so
     an exact match for the first is the sponsor card being on the frame. */
  await expect(canvas.queryByText(product.room.perimeterTab)).toBeNull();

  const [sponsor, lane, live] = tracksOf(canvas.getByText(product.room.perimeterTabLive));
  expect(sponsor.width).toBeLessThanOrEqual(1);
  expect(lane.width).toBeLessThanOrEqual(1);
  expect(live.width).toBeGreaterThan(0);
};

/**
 * The laboratories the node's own pack names, and not one decision about any of
 * them.
 *
 * The other half of the same frame (SUP-1352). It is on screen before a byte has
 * moved, so an outcome anywhere on it would be this surface claiming the one
 * thing it has no receipt for.
 */
const expectThePack: NonNullable<Story['play']> = async ({ canvas, args }) => {
  for (const peer of args.board.peers) {
    await expect(canvas.getAllByText(peer.peer.name).length).toBeGreaterThan(0);
  }
  await expect(canvas.getAllByText(product.outcome.waiting.label)).toHaveLength(args.board.peers.length);
  await expect(canvas.getByText(product.checks.willRun)).toBeVisible();
  for (const outcome of [product.outcome.admitted, product.outcome.declined, product.outcome.blocked]) {
    await expect(canvas.queryByText(outcome.label)).toBeNull();
  }
};

/** The first three tracks of the band the node's own perimeter stands in. */
function tracksOf(liveTab: HTMLElement): DOMRect[] {
  const live = liveTab.closest('section');
  expect(live).not.toBeNull();
  const band = (live as HTMLElement).parentElement as HTMLElement;
  expect(band).not.toBeNull();
  return [...band.children].slice(0, 3).map((cell) => cell.getBoundingClientRect());
}

/**
 * Act 1: the first moment of a session, before anyone has asked.
 *
 * The act the camera opens on. No handshake has come in and the node has asked
 * nobody, so there is no sponsor and no peer — and since SUP-1353 the band does
 * not hold the sponsor's column open for one: its width and its lane's go to the
 * node's own room, which is the only perimeter the node can honestly draw at
 * this moment.
 *
 * With half (1) wired (SUP-1352), a board with no peers at all is a node whose
 * pack names no laboratory — a laboratory's own screen, which asks nobody. It
 * stays a story because that deployment is one this application supports; the
 * frame a node with laboratories to ask draws is `OpeningWithThePack`.
 */
export const Opening: Story = {
  args: { board: roomOpening, events: eventsEarly, elapsed: '00:04' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectNoSponsorColumn,
};

/**
 * The same moment with the peers the node's own pack names, which is what the
 * room draws since SUP-1352.
 *
 * Nothing here is new design. It is the frame `Question` already draws: three
 * laboratories with no outcome and four checks about to run, which is the state
 * `PeerPerimeter` was built for in SUP-1309. The node holds that list before it
 * has contacted any of them — its officer-signed pack names them, its signed
 * entity set says which of its peers are laboratories, and the console puts the
 * same three on screen under "Who may ask".
 *
 * This is the opening frame the recording is meant to open on, and it is the one
 * that shows what the width the left column gave back is for: the laboratories'
 * column is the one with something in it to read.
 */
export const OpeningWithThePack: Story = {
  args: { board: roomOpeningWithPack, events: eventsEarly, elapsed: '00:04' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  /* Both halves of the opening act on one frame: no sponsor column, and the
     three laboratories the pack names with no decision about any of them. */
  play: async (context) => {
    await expectNoSponsorColumn(context);
    await expectThePack(context);
  },
};

/** The same first moment on a laptop: the same composition, 480px narrower. */
export const OpeningLaptop1440: Story = {
  args: { board: roomOpeningWithPack, events: eventsEarly, elapsed: '00:04' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
  /* Two invariants, and the second one is this act's: its header carries the
     longest of the six second sentences, and at 1440 it was the one the row's
     `truncate` cut — `…and an approved versi…` (CTO, 2026-12-30). */
  play: async (context) => {
    await expectNoSponsorColumn(context);
    await expectBothSentences(context);
    await expectNothingCropped(context);
  },
};

/**
 * The instant the sponsor's handshake lands — the state the band animates into.
 *
 * Still the opening act: the agent has not started and nothing has crossed. The
 * only thing that changed is that somebody asked, and that is what brings the
 * left-hand column and its lane back at the opening act's own widths. A story
 * cannot film the 420 ms between the two, so the pair is what pins it: this one
 * asserts the column it ends at, `Opening` the width it starts from.
 *
 * The laboratories stay where they were: the pack named them before the sponsor
 * arrived and goes on naming them afterwards (SUP-1352).
 */
export const OpeningSponsorArrived: Story = {
  args: { board: roomOpeningSponsorArrived, events: eventsEarly, elapsed: '00:11' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(product.room.perimeterTab)).toBeVisible();

    const [sponsor, lane, live] = tracksOf(canvas.getByText(product.room.perimeterTabLive));
    expect(sponsor.width).toBeGreaterThan(0);
    /* The lane is back at its rest width, which is the width the travelling
       envelope is drawn to ride (`--envelope-half`, SUP-1345). */
    expect(lane.width).toBeCloseTo(128, 0);
    expect(live.left).toBeGreaterThan(sponsor.left);
  },
};

/** Act 2: the agent is reading its own records and nothing has left. */
export const Question: Story = {
  args: { board: roomQuestion, events: eventsAt('question') },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectTheConclusion,
};

/**
 * Act 3: one question, three boundaries, three outcomes in one frame.
 *
 * The clinic's own inside used to be cut by its own wall here — 592px of it in
 * 532px, with the `BOUNDARY` footer drawn over the bottom of the boundary row
 * and a styled scrollbar that draws nothing on a still (SUP-1354). It holds
 * since the `Stays inside` counts read as lines rather than plinths once the
 * frame has left the act they are the subject of.
 */
export const Laboratories: Story = {
  args: { board: roomLaboratories, events: eventsAt('laboratories'), elapsed: '03:10' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectTheConclusion(context);
    await expectNothingCropped(context);
  },
};

/**
 * Act 4: the sealed exchange, with the count inside the clinic's wall only.
 *
 * The other frame SUP-1354 closes: 592px in 552px, the act where the clinic's
 * perimeter carries the drawing of the sealed round *and* the conclusion *and*
 * the boundary row. All three are still on it.
 */
export const Exchange: Story = {
  args: { board: roomExchange, events: eventsAt('exchange'), elapsed: '04:02' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectTheConclusion(context);
    // A2A acts on the envelopes that crossed, and on nothing else here: one chip
    // on the heading of the list, never one per envelope (SUP-1387).
    await expect(context.canvas.getByText(operator.standards.a2a.what)).toBeInTheDocument();
    await expectNothingCropped(context);
  },
};

/** Act 5: the answer, in the sponsor's perimeter. */
export const Answer: Story = {
  args: { board: roomAnswer, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expectTheConclusion(context);
    await expectNothingCropped(context);
  },
};

/** The laptop breakpoint: same composition, third tier of detail folded away. */
export const Laptop1440: Story = {
  args: { board: roomLaboratories, events: eventsAt('laboratories'), elapsed: '03:10' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
  /**
   * Two invariants meet on this story, so its `play` runs both (SUP-1340 × SUP-1341).
   *
   * **The conclusion is on the frame**, at the width where the third tier of
   * detail folds away: the one node-authored sentence is not third-tier detail,
   * and a laptop must not be the breakpoint that loses it.
   *
   * **The rail is inside the room**, at the one width where it was not. The
   * rail's columns are a third narrower here than at 1920, so sentences wrap to
   * two lines, and `auto-cols-fr` gives every entry the height of the tallest
   * one — a band sized for one-line entries put *every* receipt chip below the
   * rail's own wall. This asserts the room gives the rail the height its entries
   * need; `Room/Session timeline → Laptop` asserts the entries fit that height.
   */
  play: async (context) => {
    await expectTheConclusion(context);
    /* Visible without scrolling, not merely present: the perimeters are what
       gives the rail its height back here (SUP-1340), and they scroll by
       design — so the sentence being in the DOM says nothing about it being on
       the laptop's frame. Measured: it sits at the top of the body, and what
       scrolls is the detail under it. */
    const sentence = context.canvas.getByText(context.args.board.perimeter?.agentConclusion ?? '');
    const body = sentence.closest('[role="group"]') as HTMLElement;
    expect(body).not.toBeNull();
    const sentenceBox = sentence.getBoundingClientRect();
    const bodyBox = body.getBoundingClientRect();
    expect(sentenceBox.top).toBeGreaterThanOrEqual(bodyBox.top);
    expect(sentenceBox.bottom).toBeLessThanOrEqual(bodyBox.bottom);

    const rail = context.canvasElement.querySelector<HTMLElement>('section[aria-label]:has(ol)');
    expect(rail).not.toBeNull();
    const wall = (rail as HTMLElement).getBoundingClientRect();
    const entries = (rail as HTMLElement).querySelectorAll('li');
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.getBoundingClientRect().bottom).toBeLessThanOrEqual(wall.bottom);
    }

    /* And the third: nothing on this frame is cropped, outside it, or over
       anything else (SUP-1337). */
    await expectNothingCropped(context);
  },
};

/** The laptop breakpoint on the act the agent spends inside its own records. */
export const Laptop1440Question: Story = {
  args: { board: roomQuestion, events: eventsAt('question') },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectNothingCropped,
};

/** The laptop breakpoint on the act that fills the clinic's own perimeter. */
export const Laptop1440Exchange: Story = {
  play: expectNothingCropped,
  args: { board: roomExchange, events: eventsAt('exchange'), elapsed: '04:02' },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/**
 * The laptop breakpoint on the act the video ends on.
 *
 * The answer act is the narrowest the laboratory column ever gets, and the
 * fullest the clinic's own perimeter ever is — so it is the frame where a 1440
 * screen either keeps the vocabulary or drops it (SUP-1337).
 */
export const Laptop1440Answer: Story = {
  play: expectNothingCropped,
  args: { board: roomAnswer, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage width={1440} height={900}>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/** Below the agreed minimum: a legitimate answer, not an error. */
export const Suppressed: Story = {
  args: { board: roomAnswerSuppressed, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/**
 * The longest plausible string in every slot that takes one.
 *
 * The same defect as the two acts above, on the stress story rather than on an
 * act: at 1920 *Universitätsklinikum Nord-Ost, Department of Haematology* hid
 * 45px of its own inside with no shade to say so (QA, SUP-1337) — 140px and six
 * overprints before that PR. The fold that closes the laboratories and exchange
 * acts closes this one too, which is the point of folding a tier rather than
 * trimming a frame: it is the longest name and the longest conclusion that have
 * the least room to spare, so the story that proves the fold is general is this
 * one (SUP-1354).
 */
export const LongText: Story = {
  args: { board: roomLongText, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectNothingCropped,
};

/** A session that has only just opened: most of the rail is still ahead. */
export const EarlySession: Story = {
  args: { board: roomQuestion, events: eventsEarly, elapsed: '00:21' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};
