import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, within } from 'storybook/test';
import { copy } from '@/copy/dashboard';
import {
  boardExchange,
  boardLaboratory,
  boardLabs,
  boardOrganizations,
  boardProof,
  boardQuestion,
  boardResult,
  boardResultRequester,
  FROZEN_NOW,
} from '@/fixtures/session';
import { expectFitsTheStage, expectNoOverflow, narrowViewport } from '@/test/narrow';
import { DemoBoard, DemoBoardUnavailable } from './DemoBoard';
import { SceneFrame } from './SceneFrame';

/**
 * The storyboard, scene by scene, each inside a 1920×1080 frame — the size it will
 * be filmed at. The act is a field of the session state, not a slide index: the
 * board moves when the nodes move.
 *
 * Every scene asserts that it fits that frame. `SceneFrame` hides what does not,
 * the way the camera does, so an overflowing scene is not something a reviewer
 * notices — the first arrangement tried for the exchange panel fell 155px past the
 * bottom and looked finished (SUP-1277).
 */
const meta = {
  title: 'Board/DemoBoard',
  component: DemoBoard,
  parameters: {
    review: {
      order: [
        'Scene1TwoOrganizations',
        'Scene2TheQuestion',
        'Scene3ThreeLabs',
        'Scene4TheExchange',
        'Scene5TheResult',
        'Scene5TheResultAsReceived',
        'Scene6TheProof',
        'LaboratoryAfterItsRun',
      ],
    },
    docs: {
      description: {
        component:
          'The whole filmed screen. One story per storyboard scene: 0:00 two organizations, 0:10 the question, 0:22 three labs, 0:45 the exchange, 0:55 the result, 1:10 the proof.',
      },
    },
  },
  args: { state: boardLabs, now: FROZEN_NOW },
  decorators: [
    (Story) => (
      <SceneFrame>
        <Story />
      </SceneFrame>
    ),
  ],
} satisfies Meta<typeof DemoBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 0:00–0:10 — two organizations, two clouds, one pinned channel. */
export const Scene1TwoOrganizations: Story = { args: { state: boardOrganizations }, play: expectFitsTheStage };

/** 0:10–0:22 — the question, answered inside the Clinic perimeter. */
export const Scene2TheQuestion: Story = { args: { state: boardQuestion }, play: expectFitsTheStage };

/** 0:22–0:55 — three labs, three outcomes. The scene the recording is built around. */
export const Scene3ThreeLabs: Story = { args: { state: boardLabs }, play: expectFitsTheStage };

/**
 * 0:45–0:55 — the exchange, while it is running.
 *
 * The only scene a session can show `running` in: the rounds cross after the
 * laboratory has been admitted and before the answer exists, so a panel drawn only
 * beside the answer can state nothing but `done` (SUP-1277). The conclusion that
 * asked for the run is still beside it; the result scene is this one with the
 * answer added and the conclusion spent.
 */
export const Scene4TheExchange: Story = {
  args: { state: boardExchange },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: copy.psi.title })).toBeInTheDocument();
    await expect(canvas.getByText(copy.psi.running)).toBeVisible();
    // The conclusion is on screen while the run it asked for is in flight.
    await expect(canvas.getByText(copy.perimeter.conclusionLabel)).toBeVisible();
    await expectFitsTheStage({ canvasElement });
  },
};

/** 0:55–1:10 — narrowed passport, private set intersection, one typed message out. */
export const Scene5TheResult: Story = { args: { state: boardResult }, play: expectFitsTheStage };

/** 1:10–1:30 — verify over the session's receipts. */
export const Scene6TheProof: Story = { args: { state: boardProof }, play: expectFitsTheStage };

/**
 * 0:45 from the laboratory's side: the same run, and no result.
 *
 * It emits no `CohortResult` — the answer is the requester's to report onward — so its session
 * never reaches the result act and the exchange panel belongs to the act it is in. Two completed
 * rounds, its own size bucket, and visibly no count and no result hash (SUP-1284). That act is
 * `exchange`, and this screen is the last one a laboratory holds: it was called rather than
 * calling, so there is no handshake panel, and nothing arrives after the run (SUP-1277).
 */
export const LaboratoryAfterItsRun: Story = {
  args: { state: boardLaboratory },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: copy.psi.title })).toBeInTheDocument();
    await expect(canvas.getByRole('heading', { name: copy.perimeter.title })).toBeInTheDocument();
    await expect(canvas.queryByText(copy.handshake.subtitle)).toBeNull();
    await expectFitsTheStage({ canvasElement });
  },
};

/**
 * 0:55 from the requester's side: the answer, and nothing beside it.
 *
 * The sponsor holds no passport of its own and ran no intersection, so the cohort size takes the
 * frame. This is the one board the whole arc is addressed to, and before SUP-1284 it read
 * `No result yet.`
 */
export const Scene5TheResultAsReceived: Story = { args: { state: boardResultRequester }, play: expectFitsTheStage };

/**
 * A session that has started and in which nothing has been verified yet.
 *
 * The header is on screen — the node answered, and the clock is its own — and the
 * frame below it is empty. No card, because no organization has been verified by
 * anybody, and no channel between cards that are not there.
 */
export const NothingVerifiedYet: Story = {
  args: { state: { ...boardOrganizations, organizations: [], header: { ...boardOrganizations.header, pinned: [] } } },
};

/** The dashboard has no state yet. Nothing is drawn in its place. */
export const NodeUnreachable: Story = {
  render: () => <DemoBoardUnavailable reason="unreachable" />,
};

export const LoadingFromNode: Story = {
  render: () => <DemoBoardUnavailable reason="loading" />,
};

/**
 * The board is a screen, not a picture: it is checked at 390px too, so a reviewer
 * on a phone and the recording see the same information in different arrangements.
 */
export const Narrow390: Story = {
  args: { state: boardLabs },
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
