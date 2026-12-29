import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { product } from '@/copy/product';
import { Agent, AgentOrb } from './AgentOrb';

const meta = {
  title: 'Room/Agent',
  component: AgentOrb,
  parameters: {
    docs: {
      description: {
        component:
          'The only element on a Session Room frame that moves on its own, and it moves for one reason: to say that something is happening inside a perimeter that nobody outside it can see. Under `prefers-reduced-motion` the animation stops and the state is still readable from the core colour.',
      },
    },
  },
  args: { label: 'Clinic agent', state: 'thinking' },
} satisfies Meta<typeof AgentOrb>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Waiting, thinking, settled — the three an agent is ever in. */
export const States: Story = {
  render: () => (
    <div className="grid gap-6">
      <Agent state="waiting" name="Pharma" title={product.agent.waitingTitle} detail={product.agent.waitingDetail} />
      <Agent
        state="thinking"
        size="lg"
        name="Clinic"
        title={product.agent.readingTitle}
        detail={`86 ${product.agent.readingDetail}`}
      />
      <Agent state="settled" name="Clinic" title={product.agent.answeredTitle} detail={product.agent.answeredDetail} />
    </div>
  ),
};

/** The three sizes, so the orb is the same object at every scale. */
export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-8">
      <AgentOrb state="thinking" size="sm" label="small" />
      <AgentOrb state="thinking" size="md" label="medium" />
      <AgentOrb state="thinking" size="lg" label="large" />
    </div>
  ),
};
