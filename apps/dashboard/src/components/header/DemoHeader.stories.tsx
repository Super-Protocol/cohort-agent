import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { copy } from '@/copy/dashboard';
import { boardLabs, boardQuestion, FROZEN_NOW } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { DemoHeader } from './DemoHeader';

/**
 * A session id as a deployment writes it: `s-<organization>` by default, or whatever
 * `COHORT_SESSION_ID` was set to. Longer than eight characters and hyphenated, which
 * is what the span-id treatment got wrong.
 */
const SESSION_NAME = 's-qa-1336';

/**
 * The session cell is the session id, character for character.
 *
 * Drawn as a span id it was cut to eight characters and grouped in fours, so
 * `s-qa-1336` read `s-qa -133 6` and `s-cohort` read `s-co hort` — the one cell a
 * viewer reads to know which session is on screen, showing a name no session has
 * (SUP-1350). Asserted against the whole value, because a cut this story could
 * still pass would be the defect itself.
 */
async function expectSessionIdWhole({ canvasElement }: { canvasElement: HTMLElement }) {
  const label = [...canvasElement.querySelectorAll<HTMLElement>('span')].find(
    (cell) => cell.textContent === copy.header.sessionLabel,
  );
  expect(label).toBeDefined();
  expect(label?.nextElementSibling?.textContent).toBe(SESSION_NAME);
}

const meta = {
  title: 'Header/DemoHeader',
  component: DemoHeader,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <Story />
      </IdentifierProvider>
    ),
  ],
  args: { state: boardLabs.header, now: FROZEN_NOW },
  parameters: {
    docs: {
      description: {
        component:
          'The only persistent element of the recording: clock, elapsed counter, both pinned digests, synthetic-data marker. The playback indicator appears only while a segment is genuinely sped up.',
      },
    },
  },
} satisfies Meta<typeof DemoHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Scene 2 is the one scene with a playback indicator. */
export const WithPlaybackIndicator: Story = {
  args: { state: boardQuestion.header },
};

/**
 * The clock a deployment shows: the node's own `observedAt`, read again on every
 * poll. `now` is the story override and is not set here, so this is the path the
 * recording takes.
 */
export const ClockFromTheNode: Story = {
  args: {
    state: { ...boardLabs.header, observedAt: '2026-12-27T14:04:11.000Z' },
    now: undefined,
  },
};

/** The session id a deployment serves, whole on the header. */
export const SessionName: Story = {
  args: { state: { ...boardLabs.header, sessionId: SESSION_NAME } },
  play: expectSessionIdWhole,
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
