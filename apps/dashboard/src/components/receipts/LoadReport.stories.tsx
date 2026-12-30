import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { product } from '../../copy/product';
import { refusalOf } from '../../lib/product/compose';
import { LoadReport } from './LoadReport';

/**
 * The session this node is serving, as the Receipts screen hands it over: the
 * name the node gave the session, and the organizations its own published bundle
 * carries.
 */
const SESSION = { sessionId: 's-cohort', participants: ['clinic'] };

/** A `cohort-agent verify --json` report over that session, trimmed to what is read. */
const report = {
  verdict: 'VERIFIED',
  sessionId: 's-cohort',
  participants: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
  spans: 286,
  bundleDir: 'recordings/2026-12-28/s-cohort',
  trustAnchor: '/home/auditor/cohort-agent/recordings/2026-12-28/anchor',
  steps: [{ number: 1, id: 'manifest', title: 'Every file…', status: 'ok', findings: [] }],
  lines: [{ kind: 'headline', text: 'VERIFIED', tone: 'ok' }],
  camera: [{ kind: 'headline', text: 'VERIFIED', tone: 'ok' }],
};

const file = (body: unknown) => new File([JSON.stringify(body)], 'verify.json', { type: 'application/json' });

const meta = {
  title: 'Receipts/Load a verify report',
  component: LoadReport,
  parameters: {
    review: { order: ['Closed', 'Open', 'Accepted', 'AnotherSession', 'AnotherAnchor', 'NotAReport'] },
    docs: {
      description: {
        component:
          'How a verdict reaches the Receipts screen with no redeploy: the JSON a verify run produced on another machine, read in this browser and checked against the session in front of the reader (SUP-1355).',
      },
    },
  },
  args: { session: SESSION, loaded: false, onLoad: fn(), onClear: fn() },
  decorators: [
    (Story) => (
      <div className="flex min-h-120 justify-end bg-surface-1 p-5">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof LoadReport>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The action as the header carries it, before anybody presses it. */
export const Closed: Story = {};

export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await expect(canvas.getByRole('button', { name: product.receipts.load.submit })).toBeInTheDocument();
  },
};

/** The report of this session: accepted, and the panel closes behind it. */
export const Accepted: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.file), file(report));

    await waitFor(() => expect(args.onLoad).toHaveBeenCalledOnce());
    await expect(canvas.queryByRole('button', { name: product.receipts.load.submit })).toBeNull();
  },
};

/**
 * A verdict over another session, refused in one line.
 *
 * This is the failure the action exists to make impossible: a screen that
 * accepted it would put somebody else's VERIFIED over this node's receipts.
 */
export const AnotherSession: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(
      canvas.getByLabelText(product.receipts.load.file),
      file({ ...report, sessionId: 's-other' }),
    );

    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(
      refusalOf({ reason: 'other-session', theirs: 's-other', ours: SESSION.sessionId }),
    );
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};

/** The same session name, anchored over a cohort this node was not in. */
export const AnotherAnchor: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(
      canvas.getByLabelText(product.receipts.load.file),
      file({ ...report, participants: ['pharma', 'lab-a'] }),
    );

    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(
      refusalOf({ reason: 'other-anchor', theirs: 'pharma, lab-a', ours: 'clinic' }),
    );
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};

/** Any other JSON, and anything that is not JSON at all, reads the same. */
export const NotAReport: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.file), file({ hello: 'world' }));

    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(refusalOf({ reason: 'not-a-report' }));
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};
