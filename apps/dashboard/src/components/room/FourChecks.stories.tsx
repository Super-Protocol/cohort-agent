import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { NOT_STARTED } from '@/lib/room';
import { FourChecks } from './FourChecks';

const meta = {
  title: 'Room/Four checks',
  component: FourChecks,
  parameters: {
    docs: {
      description: {
        component:
          'The handshake. A check that never ran is neutral, never red — a BLOCKED peer shows three resolved checks and one that did not happen. The labels are written for somebody who has never heard the word attestation; "bolts" is a design metaphor and never reaches the screen.',
      },
    },
  },
  args: { states: ['pass', 'pass', 'pass', 'pass'] },
} satisfies Meta<typeof FourChecks>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The four outcomes of a handshake, as the strip renders them. */
export const EveryOutcome: Story = {
  render: () => (
    <div className="grid max-w-3xl gap-6">
      <Row label={product.outcome.admitted.label} states={['pass', 'pass', 'pass', 'pass']} />
      <Row label={product.outcome.declined.label} states={['pass', 'pass', 'pass', 'declined']} />
      <Row label={product.outcome.blocked.label} states={['pass', 'pass', 'fail', 'skipped']} />
      <Row label={product.checks.notContacted} states={NOT_STARTED} />
      <Row label={product.checks.state.active} states={['pass', 'active', 'pending', 'pending']} />
    </div>
  ),
};

/** The same row without labels, for a card that has already named them. */
export const Bare: Story = {
  render: () => (
    <div className="grid max-w-md gap-3">
      <FourChecks variant="bare" states={['pass', 'pass', 'pass', 'pass']} />
      <FourChecks variant="bare" states={['pass', 'pass', 'fail', 'skipped']} />
    </div>
  ),
};

/** Grayscale: position and fill have to carry the state when colour cannot. */
export const WithoutColour: Story = {
  render: () => (
    <div className="grid max-w-3xl gap-6" style={{ filter: 'grayscale(1)' }}>
      <Row label={product.outcome.declined.label} states={['pass', 'pass', 'pass', 'declined']} />
      <Row label={product.outcome.blocked.label} states={['pass', 'pass', 'fail', 'skipped']} />
    </div>
  ),
};

/**
 * The row that is **not** a handshake (SUP-1389).
 *
 * On the operator console's peer card a public fetch answers two of the four
 * checks and nothing can answer the other two yet: the third is this
 * organization's own decision and the fourth happens between two enclaves. Two
 * full bars beside two empty ones read as *two of four failed* to a reader who
 * does not stop for the paragraph underneath, so each grey one says what it is
 * waiting for.
 *
 * The notes are inside this component's own grid rather than drawn under it,
 * which is what keeps them folding with the bars at the narrow width below.
 */
export const WaitingOnSomethingElse: Story = {
  render: () => (
    <div className="grid max-w-3xl gap-6">
      <FourChecks
        states={['pass', 'pass', 'pending', 'pending']}
        notes={{ digest: operator.peers.decidedByYou, boundary: operator.peers.decidedLater }}
      />
      {/* The same row at the width where the strip folds to two columns. */}
      <div className="max-w-56">
        <FourChecks
          states={['pass', 'pass', 'pending', 'pending']}
          notes={{ digest: operator.peers.decidedByYou, boundary: operator.peers.decidedLater }}
        />
      </div>
    </div>
  ),
};

function Row({ label, states }: { label: string; states: Parameters<typeof FourChecks>[0]['states'] }) {
  return (
    <div className="grid gap-2">
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</p>
      <FourChecks states={states} />
    </div>
  );
}
