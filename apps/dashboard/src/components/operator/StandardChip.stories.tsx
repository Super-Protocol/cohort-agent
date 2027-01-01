import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '@/copy/operator';
import { StandardChip, type StandardId } from './StandardChip';

/**
 * The open standard a particular element of the product is built on.
 *
 * Denis asked for the CEO's eight to be visible, "but reasonably", and reasonably
 * is two things: one canonical place — the Overview's table, fed by
 * `GET /internal/console/facts` — and a chip only where the standard actually
 * acts. This is the chip, and this page is where all eight can be read at once,
 * which is the one thing the product deliberately never shows: on a screen they
 * appear one at a time, beside the thing they are about.
 *
 * The chip asserts nothing the node did. It names the protocol the element beside
 * it is *implemented with*, which is why it never sits on an outcome, a verdict or
 * a receipt's seal — and why it is outlined, faint, and the last thing on its card
 * a reader should notice.
 */
const meta = {
  title: 'Operator console/Standard chip',
  component: StandardChip,
  args: { id: 'cedar' },
  parameters: {
    review: { order: ['AllEight', 'InPlace'] },
    docs: {
      description: {
        component:
          'Where each one sits: Cedar on the rule this node’s engine evaluates, IETF RATS on the four checks, OAuth 2.1 · OIDC on the provider fact in who-am-I, OpenTelemetry on the receipt column of the change history, MCP on the records server, SPIFFE on the agent passport, A2A on the envelopes that crossed. NeMo Guardrails has no placement until the rails run (SUP-1394), and its Overview row says so.',
      },
    },
  },
} satisfies Meta<typeof StandardChip>;

export default meta;
type Story = StoryObj<typeof meta>;

const IDS = Object.keys(operator.standards) as StandardId[];

/**
 * All eight, with the sentence each one carries for a screen reader.
 *
 * `RATS` with nothing behind it is an acronym; the accessible name and the
 * `title` carry the fact, so a reader who does not recognise the word still
 * learns it. One wording, shared with the Overview row (`operator.standards`).
 */
export const AllEight: Story = {
  render: () => (
    <ul className="grid max-w-xl gap-3">
      {IDS.map((id) => (
        <li key={id} className="flex items-center gap-3">
          <StandardChip id={id} />
          <span className="min-w-0 text-sm text-muted-foreground">{operator.standards[id].what}</span>
        </li>
      ))}
    </ul>
  ),
  play: async ({ canvas }) => {
    for (const id of IDS) {
      // The label is `aria-hidden`; the sentence is the accessible name, which is
      // the whole point of the chip.
      await expect(canvas.getAllByText(operator.standards[id].what).length).toBeGreaterThan(0);
    }
  },
};

/**
 * Beside something, which is the only way it is ever drawn.
 *
 * A heading with a chip on it reads as a heading. A chip on a card of its own
 * reads as a badge, and a wall of them reads as a sponsor list — which is what
 * "reasonably" was asked to prevent.
 */
export const InPlace: Story = {
  render: () => (
    <div className="grid max-w-md gap-4">
      <section className="rounded-xl border border-border bg-surface-1 p-4">
        <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>Crosses the boundary</span>
          <StandardChip id="a2a" />
        </p>
        <p className="mt-2 font-mono text-sm">CohortResult</p>
      </section>
      <section className="rounded-xl border border-border bg-surface-1 p-4">
        <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          <span>Agent passport</span>
          <StandardChip id="spiffe" />
        </p>
        <p className="mt-2 font-mono text-xs break-all">
          spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01
        </p>
      </section>
    </div>
  ),
};
