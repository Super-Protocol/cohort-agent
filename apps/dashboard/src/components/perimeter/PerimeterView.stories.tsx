import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '@/components/primitives/Identifier';
import { perimeterQuestion, perimeterResult } from '@/fixtures/session';
import { expectNoOverflow, narrowViewport } from '@/test/narrow';
import { PerimeterView } from './PerimeterView';

const meta = {
  title: 'Perimeter/PerimeterView',
  component: PerimeterView,
  decorators: [
    (Story) => (
      <IdentifierProvider>
        <Story />
      </IdentifierProvider>
    ),
  ],
  args: { state: perimeterResult },
  parameters: {
    review: {
      order: ['InboundAndOutbound', 'TheQuestion', 'NothingHasCrossedEitherWay', 'EmptyPerimeter', 'Narrow390'],
    },
    docs: {
      description: {
        component:
          'A lot of traffic inside the dashed frame and the typed messages that went through it. A crossing row is wider than the frame and runs through the dashed border into the lane outside, so the boundary is drawn broken exactly where a message crossed it. The bars are counts the node holds; the agent’s conclusion is the node’s own session state and is labelled as such, because no receipt carries the text of a model call.',
      },
    },
  },
} satisfies Meta<typeof PerimeterView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Scene 4: the criterion that came in, and the one typed answer going back out. */
export const InboundAndOutbound: Story = {};

/**
 * Scene 2. Pharma's criterion is already inside — it is the session's first typed
 * message — and the agent's conclusion is the hinge into scene 3.
 */
export const TheQuestion: Story = { args: { state: perimeterQuestion } };

/** Nothing either way. The only state in which the frame is genuinely untouched. */
export const NothingHasCrossedEitherWay: Story = {
  args: { state: { ...perimeterQuestion, crossing: [], agentConclusion: undefined } },
};

/** A quiet session: the frame exists before there is anything in it. */
export const EmptyPerimeter: Story = {
  args: {
    state: {
      nodeName: 'Clinic',
      nodeHostname: 'clinic.conf-apps.superprotocol.dev',
      inside: [],
      crossing: [],
    },
  },
};

export const Narrow390: Story = {
  decorators: [narrowViewport],
  play: expectNoOverflow,
};
