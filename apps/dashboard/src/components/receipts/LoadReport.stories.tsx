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
const SESSION = { sessionId: 's-cohort', participants: ['clinic'], startedAt: '2026-12-28T20:36:00.000Z' };

/** A `cohort-agent verify --json` report over that session, trimmed to what is read. */
const report = {
  verdict: 'VERIFIED',
  sessionId: 's-cohort',
  participants: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
  startedAt: '2026-12-28T20:34:08.000Z',
  endedAt: '2026-12-28T20:41:50.000Z',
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
    review: {
      order: [
        'Closed',
        'Open',
        'Accepted',
        'TheSameFileTwice',
        'AnotherSession',
        'AnotherAnchor',
        'NotAReport',
        'AUrlThatCannotBeRead',
      ],
    },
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
    // Our picker, not the browser's: nothing on this panel is Chrome's string in
    // Chrome's language. The input is still the thing the label names.
    await expect(canvas.getByLabelText(product.receipts.load.choose)).toHaveAttribute('type', 'file');
    await expect(canvas.getByText(product.receipts.load.noFile)).toBeInTheDocument();
    // It overlays the column and closes like a dialog, and focus is inside it.
    const dialog = canvas.getByRole('dialog', { name: product.receipts.load.title });
    await expect(dialog).toHaveFocus();
  },
};

/**
 * Escape closes it, and focus comes back to the button that opened it.
 *
 * The panel reads as a dialog — it overlays the third column and carries a Close
 * button — so a reader who opened it from the keyboard has to be able to leave it
 * the same way (Design Engineer, 2026-12-30).
 */
export const EscapeCloses: Story = {
  play: async ({ canvas }) => {
    const open = canvas.getByRole('button', { name: product.receipts.load.action });
    await userEvent.click(open);
    await expect(canvas.getByRole('dialog', { name: product.receipts.load.title })).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull());
    await expect(open).toHaveFocus();
  },
};

/** The report of this session: accepted, and the panel closes behind it. */
export const Accepted: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.choose), file(report));

    await waitFor(() => expect(args.onLoad).toHaveBeenCalledOnce());
    await expect(canvas.queryByRole('button', { name: product.receipts.load.submit })).toBeNull();
  },
};

/**
 * The same file, picked twice.
 *
 * A file input fires `change` on a value that changed, so a picker left holding
 * the last file is a control that does nothing the second time it is used — and
 * the second time is exactly a reader fixing what the refusal told them about and
 * choosing the same report again.
 */
export const TheSameFileTwice: Story = {
  play: async ({ args, canvas }) => {
    const open = canvas.getByRole('button', { name: product.receipts.load.action });
    const chosen = file(report);

    await userEvent.click(open);
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.choose), chosen);
    await waitFor(() => expect(args.onLoad).toHaveBeenCalledOnce());

    await userEvent.click(open);
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.choose), chosen);
    await waitFor(() => expect(args.onLoad).toHaveBeenCalledTimes(2));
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
      canvas.getByLabelText(product.receipts.load.choose),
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
      canvas.getByLabelText(product.receipts.load.choose),
      file({ ...report, participants: ['pharma', 'lab-a'] }),
    );

    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(
      refusalOf({ reason: 'other-anchor', theirs: 'pharma, lab-a', ours: 'clinic' }),
    );
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};

/**
 * A URL the browser cannot read, submitted from the field with the return key.
 *
 * Both halves matter: the field is a control, so pressing return in it does what
 * the button beside it does, and whatever the browser refused — a cross-origin
 * read, a host that is not there — is said as the browser said it, because a
 * reader who pasted a URL needs to know which of those it was.
 */
export const AUrlThatCannotBeRead: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.type(canvas.getByLabelText(product.receipts.load.url), 'http://127.0.0.1:1/verify.json{Enter}');

    await expect(await canvas.findByRole('alert')).toHaveTextContent('could not be read in this browser');
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};

/** Any other JSON, and anything that is not JSON at all, reads the same. */
export const NotAReport: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: product.receipts.load.action }));
    await userEvent.upload(canvas.getByLabelText(product.receipts.load.choose), file({ hello: 'world' }));

    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(refusalOf({ reason: 'not-a-report' }));
    await expect(args.onLoad).not.toHaveBeenCalled();
  },
};
