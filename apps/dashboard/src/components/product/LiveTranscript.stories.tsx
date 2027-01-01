import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, waitFor } from 'storybook/test';
import { SceneFrame } from '@/components/board/SceneFrame';
import { product } from '@/copy/product';
import { nodeSessions, roomAnswer, sessionReceipts } from '@/fixtures/product';
import { verifyTranscript } from '@/fixtures/verify-transcript';
import type { ProductState } from '@/lib/product/stream';
import type { VerifyLine } from '@/lib/session';
import type { VerifyReportRead } from '@/server/verify-report';
import { LiveTranscript } from './LiveTranscript';

/**
 * The closing shot: the verify run, in the form the CLI prints to a terminal.
 *
 * What these stories hold is the claim SUP-1339 was filed for. `verify --json` carries the
 * transcript twice — `camera`, folded to 24 lines, and `lines`, every finding with every value in
 * full — and the screen that gets filmed must show the first. The long form is still reachable,
 * behind the one action, because a reader who came to copy a digest out of the transcript is why
 * `--verbose` exists; and a report written before the CLI carried `camera` is shown as the long
 * transcript it is, said out loud rather than passed off as the frame's.
 *
 * `verifyTranscript` is not written by a designer: it is what the CLI classified over the bundle
 * five real nodes produced in the end-to-end suite, and the CLI's own suite holds it to 24 lines of
 * 100 characters.
 */

/** The smallest `EventSource` that satisfies this component, under the story's control. */
class ScriptedEventSource extends EventTarget {
  static last: ScriptedEventSource | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    super();
    ScriptedEventSource.last = this;
  }

  send(payload: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }

  close(): void {
    this.closed = true;
  }
}

function withScriptedStream<T>(story: () => T): T {
  (globalThis as { EventSource?: unknown }).EventSource = ScriptedEventSource;
  return story();
}

/**
 * The long form, at the length it really has: one line per span signature and nothing folded.
 *
 * Over the committed recording `lines` is 104 entries against `camera`'s 22, and the shape of the
 * difference is this — a line per checked value, each carrying the span id and the key id in full.
 * The length is what makes `EveryFinding` measurable: it is a transcript, not a frame.
 */
const everyFinding: VerifyLine[] = [
  { kind: 'headline', tone: 'ok', text: 'VERIFIED' },
  { kind: 'ok', text: 'clinic: span 5349c6569a475bfe signature verifies with receipt key 0b9f2c1d4e6a8b00' },
  ...Array.from({ length: 100 }, (_, index) => ({
    kind: 'ok' as const,
    text: `clinic: span ${index.toString(16).padStart(16, '0')} signature verifies with receipt key 0b9f2c1d4e6a8b00`,
  })),
  { kind: 'ok', text: 'clinic -> lab-a: ADMITTED — permitted by clinic-aggregates' },
  { kind: 'dim', text: '5 nodes, 341 spans, offline re-check against recordings/2026-12-28/anchor, 0.3 s' },
];

const report = (lines: { camera?: VerifyLine[] }): VerifyReportRead => ({
  verdict: 'VERIFIED',
  checks: [{ id: 'manifest', state: 'pass' }],
  transcript: lines.camera ?? everyFinding,
  everyFinding,
  cameraForm: lines.camera !== undefined,
  anchor: 'recordings/2026-12-28/anchor',
  bundlePath: 'recordings/2026-12-28/s-cohort',
  counts: { receipts: 341, nodes: 5 },
  sessionId: 's-cohort',
  organizations: ['clinic', 'lab-a', 'lab-b', 'lab-c', 'pharma'],
});

const state = (verify: VerifyReportRead): ProductState => ({
  board: roomAnswer,
  receipts: sessionReceipts,
  sessions: nodeSessions,
  spans: [],
  participants: ['clinic'],
  bundleStartedAt: '2026-12-28T20:34:08.000Z',
  verify,
});

const meta = {
  title: 'Product/LiveTranscript',
  component: LiveTranscript,
  parameters: {
    review: { order: ['TheCameraForm', 'EveryFinding', 'AReportWithoutTheCameraForm'] },
    docs: {
      description: {
        component:
          'The /receipts/transcript screen as it is served: the CLI’s camera form by default, every finding behind one action.',
      },
    },
  },
  decorators: [
    (Story) =>
      withScriptedStream(() => (
        <SceneFrame>
          <Story />
        </SceneFrame>
      )),
  ],
} satisfies Meta<typeof LiveTranscript>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The frame the transcript arrived in.
 *
 * The preview renders every story once per theme and only one of the copies is subscribed to the
 * stream the story drives, so a measurement has to be taken on the copy that got the event rather
 * than on the first frame in the document.
 */
const frameOf = (canvasElement: HTMLElement): HTMLElement | undefined =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-testid="scene-frame"]')].find(
    (frame) => frame.querySelector('li') !== null,
  );

/**
 * The lines on screen, as a camera sees them.
 *
 * `innerText` rather than `textContent`: the CLI pads its names and verdicts into columns, and a
 * line is read off the frame with the mark the component draws in front of it.
 */
const linesOnScreen = (canvasElement: HTMLElement): string[] =>
  [...(frameOf(canvasElement)?.querySelectorAll<HTMLElement>('li') ?? [])].map((line) => line.innerText);

const onScreen = (canvasElement: HTMLElement, text: string): boolean =>
  linesOnScreen(canvasElement).some((line) => line.includes(text));

/**
 * Whether the last line of the transcript is still inside the filmed frame.
 *
 * Measured on the line and not on the frame's `scrollHeight`: the terminal is a `flex-1` child of a
 * full-height column, so a transcript longer than the screen is clipped inside it and the frame
 * goes on reporting that everything fits. What the camera records is whether the closing line — the
 * cost and the anchor — is above the bottom edge, so that is what is asked.
 */
const lastLineInTheFrame = (canvasElement: HTMLElement): boolean => {
  const frame = frameOf(canvasElement);
  const last = [...(frame?.querySelectorAll<HTMLElement>('li') ?? [])].at(-1);
  if (frame === undefined || last === undefined) return false;
  return last.getBoundingClientRect().bottom <= frame.getBoundingClientRect().bottom;
};

/** A claim only the folded form makes, and a value only the long one carries. */
const FOLDED = '6 cloud roots pinned by their officers';
const IN_FULL = 'span 5349c6569a475bfe signature verifies';

/** The default: the folded transcript, which is the one that fits the frame. */
export const TheCameraForm: Story = {
  play: async ({ canvas, canvasElement }) => {
    ScriptedEventSource.last?.send({ product: state(report({ camera: verifyTranscript })) });

    await waitFor(() => expect(onScreen(canvasElement, FOLDED)).toBe(true));
    await expect(canvas.getByText(product.receipts.transcriptForm.cameraNote)).toBeVisible();
    // The long form's values are what the frame does not carry: a span id and a key id in full.
    await expect(onScreen(canvasElement, IN_FULL)).toBe(false);
    // One line of the transcript is one line of the frame, and the CLI's budget is 24 of them.
    await expect(linesOnScreen(canvasElement).length).toBeLessThanOrEqual(24);
    // And the frame holds all of them, closing line included.
    await expect(lastLineInTheFrame(canvasElement)).toBe(true);
  },
};

/** One action away: the same run with every finding and every value in full. */
export const EveryFinding: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    ScriptedEventSource.last?.send({ product: state(report({ camera: verifyTranscript })) });
    await waitFor(() => expect(onScreen(canvasElement, FOLDED)).toBe(true));

    await userEvent.click(canvas.getByRole('button', { name: product.receipts.transcriptForm.everyFinding }));

    await waitFor(() => expect(onScreen(canvasElement, IN_FULL)).toBe(true));
    await expect(canvas.getByText(product.receipts.transcriptForm.everyFindingNote)).toBeVisible();

    // And it runs past the frame, which is the whole reason it is not what the screen shows: this
    // is the state `/receipts/transcript` was in before SUP-1339, asked for here on purpose.
    await expect(lastLineInTheFrame(canvasElement)).toBe(false);
  },
};

/**
 * A report from a CLI older than `camera`.
 *
 * The fold is `apps/verify`'s and this container cannot apply it, so the screen shows the long
 * transcript and names it. What it must not do is offer a switch to a form it was never given.
 */
export const AReportWithoutTheCameraForm: Story = {
  play: async ({ canvas, canvasElement }) => {
    ScriptedEventSource.last?.send({ product: state(report({})) });

    await waitFor(() => expect(onScreen(canvasElement, IN_FULL)).toBe(true));
    await expect(canvas.getByText(product.receipts.transcriptForm.noCameraForm)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: product.receipts.transcriptForm.everyFinding })).toBeNull();
  },
};
