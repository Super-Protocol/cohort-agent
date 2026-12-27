import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { boardLabs, boardOrganizations, boardProof, boardQuestion, boardResult, FROZEN_NOW } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { DemoBoard, DemoBoardUnavailable } from './DemoBoard';
import { SceneFrame } from './SceneFrame';

/**
 * The storyboard, scene by scene, each inside a 1920×1080 frame — the size it will
 * be filmed at. The act is a field of the session state, not a slide index: the
 * board moves when the nodes move.
 */
const meta = {
  title: 'Board/DemoBoard',
  component: DemoBoard,
  parameters: {
    review: {
      order: ['Scene1TwoOrganizations', 'Scene2TheQuestion', 'Scene3ThreeLabs', 'Scene4TheResult', 'Scene5TheProof'],
    },
    docs: {
      description: {
        component:
          'The whole filmed screen. One story per storyboard scene: 0:00 two organizations, 0:10 the question, 0:22 three labs, 0:55 the result, 1:10 the proof.',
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
export const Scene1TwoOrganizations: Story = { args: { state: boardOrganizations } };

/** 0:10–0:22 — the question, answered inside the Clinic perimeter. */
export const Scene2TheQuestion: Story = { args: { state: boardQuestion } };

/** 0:22–0:55 — three labs, three outcomes. The scene the recording is built around. */
export const Scene3ThreeLabs: Story = { args: { state: boardLabs } };

/** 0:55–1:10 — narrowed passport, private set intersection, one typed message out. */
export const Scene4TheResult: Story = { args: { state: boardResult } };

/** 1:10–1:30 — verify over the session's receipts. */
export const Scene5TheProof: Story = { args: { state: boardProof } };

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
