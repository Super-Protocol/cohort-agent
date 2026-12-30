import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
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
  roomOpeningWithPack,
  roomQuestion,
} from '../../fixtures/product';
import { SessionRoom } from './SessionRoom';

const TITLE = 'Cohort feasibility — brief BRF-0042';
const SUBTITLE = 'Session s-cohort · five organizations · opened 20:39:04 UTC';

/**
 * The frame is a fixed stage so that a reviewer sees the composition at the size
 * it is designed for. 1920 × 1080 is the recording; 1080 is also a desk screen.
 */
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
  title: 'Session Room/Session Room',
  component: SessionRoom,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Opening',
        'OpeningWithThePack',
        'Question',
        'Laboratories',
        'Exchange',
        'Answer',
        'Laptop1440',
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
 * Act 1, as it is built: the first moment of a session, before anyone has said
 * anything.
 *
 * The act the camera opens on, and the one act SUP-1309 never drew a story for —
 * which is how it reached `product-1-opening.png` with both side columns empty.
 * No handshake has come in and the node has asked nobody, so there is no
 * requester and no peer, and the frame is one room on an otherwise empty stage.
 */
export const Opening: Story = {
  args: { board: roomOpening, events: eventsEarly, elapsed: '00:04' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
};

/**
 * The same moment with the peers the node's own pack names — the proposal
 * SUP-1334 puts to Denis for the blank right-hand column.
 *
 * Nothing here is new design. It is the frame `Question` already draws: three
 * laboratories with no outcome, four checks about to run, no boundary shown
 * because this node does not know theirs yet. The node holds that list before it
 * has contacted anybody — its officer-signed pack names them, and the console
 * puts the same three on screen under "Who may ask". What the built room keys on
 * instead is handshakes, so until one exists it draws nobody.
 *
 * The left column stays empty here, deliberately: a node does not know who is
 * about to ask it, and a placeholder sponsor would be the one invented thing on
 * a screen whose whole claim is that it invents nothing. The proposal for that
 * half is to give the column's width back until an inbound handshake arrives and
 * let the band animate it open — which is a width change, the one thing an act
 * is already allowed to do.
 */
export const OpeningWithThePack: Story = {
  args: { board: roomOpeningWithPack, events: eventsEarly, elapsed: '00:04' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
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

/** Act 3: one question, three boundaries, three outcomes in one frame. */
export const Laboratories: Story = {
  args: { board: roomLaboratories, events: eventsAt('laboratories'), elapsed: '03:10' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectTheConclusion,
};

/** Act 4: the sealed exchange, with the count inside the clinic's wall only. */
export const Exchange: Story = {
  args: { board: roomExchange, events: eventsAt('exchange'), elapsed: '04:02' },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectTheConclusion,
};

/** Act 5: the answer, in the sponsor's perimeter. */
export const Answer: Story = {
  args: { board: roomAnswer, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
  play: expectTheConclusion,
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
  },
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

/** The longest plausible string in every slot that takes one. */
export const LongText: Story = {
  args: { board: roomLongText, events: eventsAt('answer'), elapsed: '04:38', running: false },
  render: (args) => (
    <Stage>
      <SessionRoom {...args} />
    </Stage>
  ),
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
