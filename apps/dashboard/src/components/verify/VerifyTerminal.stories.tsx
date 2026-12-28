import type { Decorator, Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { SceneFrame } from '@/components/board/SceneFrame';
import { verifyLines, verifyWithFailure } from '@/fixtures/session';
import { verifyFailedTranscript, verifyTranscript } from '@/fixtures/verify-transcript';
import { expectFitsTheStage, expectNoOverflow, narrowViewport } from '@/test/narrow';
import { VerifyTerminal } from './VerifyTerminal';

const meta = {
  title: 'Verify/VerifyTerminal',
  component: VerifyTerminal,
  args: { status: 'done', lines: verifyLines, bundlePath: 'receipts/3f1c7a9b4e2d6058' },
  parameters: {
    review: {
      order: [
        'InTheFrame',
        'InTheFrameNotVerified',
        'Verified',
        'NotVerified',
        'Running',
        'BeforeItRuns',
        'EmptyBundle',
        'Narrow390',
      ],
    },
    docs: {
      description: {
        component:
          'The closing scene. The component renders the CLI’s own stdout, classified by the CLI — it does not compose lines of its own, which is what keeps the last frame as checkable as the first. Each line carries a mark as well as a colour.',
      },
    },
  },
} satisfies Meta<typeof VerifyTerminal>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The recording stage, with the terminal where the closing scene puts it. */
const inTheFrame: Decorator[] = [
  (Story) => (
    <SceneFrame>
      <div className="flex h-full flex-col justify-center p-16">
        <Story />
      </div>
    </SceneFrame>
  ),
];

/**
 * The real thing, in the frame it is filmed in.
 *
 * Not a transcript written to fit: `verifyTranscript` is what the CLI printed over the receipt
 * bundle five nodes produced, and this story is where "it fits on camera" stops being a promise —
 * `SceneFrame` hides what does not fit, and the check measures the frame rather than the eye
 * (SUP-1287). The CLI's own suite holds the same transcript to 24 lines of 100 characters.
 */
export const InTheFrame: Story = {
  args: { lines: verifyTranscript, bundlePath: 'recordings/2026-12-31/s-cohort-20261231' },
  decorators: inTheFrame,
  play: async (context) => {
    await expectFitsTheStage(context);
    await expectColumnsSurvive(context);
  },
};

/**
 * The columns the CLI computed, still columns after a browser has had them.
 *
 * `verify` pads the display names and the pair of parties so the verdict after them keeps one
 * column; `white-space: normal` collapses those runs of spaces and the ADMITTED / DECLINED /
 * BLOCKED column goes ragged. Measured on `innerText`, which is what a camera sees, rather than on
 * `textContent`, which keeps the spaces whatever the CSS does with them.
 */
async function expectColumnsSurvive({ canvasElement }: { canvasElement: HTMLElement }) {
  const lines = [...canvasElement.querySelectorAll<HTMLElement>('li')];
  const pair = lines.find((line) => line.innerText.includes('-> Lab B'));
  expect(pair, 'the transcript has a pair line to measure').toBeDefined();
  expect((pair as HTMLElement).innerText).toMatch(/Lab B {2,}DECLINED/);
  expect(getComputedStyle(pair as HTMLElement).whiteSpace).toBe('pre-wrap');
}

/**
 * The same frame with one receipt edited, which is the frame the demonstration is *about*.
 *
 * NOT VERIFIED is a headline in the weight VERIFIED has and a tone of its own, and it carries no
 * mark: the verdict is not one of the three checks, and a `×` in front of it would make it one.
 */
export const InTheFrameNotVerified: Story = {
  args: { lines: verifyFailedTranscript, bundlePath: 'recordings/2026-12-31/s-cohort-20261231' },
  decorators: inTheFrame,
  play: expectFitsTheStage,
};

export const Verified: Story = {};

/** What a real failure looks like. `not proven` is printed, never left silent. */
export const NotVerified: Story = { args: { lines: verifyWithFailure } };

export const Running: Story = { args: { status: 'running', lines: [] } };

export const BeforeItRuns: Story = { args: { status: 'idle', lines: [] } };

export const EmptyBundle: Story = { args: { status: 'done', lines: [] } };

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
