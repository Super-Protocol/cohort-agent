import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { pharma } from '@/fixtures/session';
import { PREFIX_LENGTH } from '@/lib/identifiers';
import { Identifier } from './Identifier';

const meta = {
  title: 'Primitives/Identifier',
  component: Identifier,
  parameters: {
    docs: {
      description: {
        component:
          'Every shortened machine identifier on the screen. The prefix length is fixed per kind and the full value is always reachable, by pointer and by screen reader.',
      },
    },
  },
  args: { value: pharma.evidenceDigest, kind: 'digest' },
} satisfies Meta<typeof Identifier>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Digest: Story = {};

export const EveryKind: Story = {
  render: () => (
    <table className="text-sm">
      <tbody>
        {(Object.keys(PREFIX_LENGTH) as (keyof typeof PREFIX_LENGTH)[]).map((kind) => (
          <tr key={kind}>
            <th scope="row" className="py-1 pr-4 text-left font-normal text-muted-foreground">
              {kind}
            </th>
            <td className="py-1 pr-4 font-mono text-xs text-faint-foreground">{PREFIX_LENGTH[kind]}</td>
            <td className="py-1">
              <Identifier value={pharma.evidenceDigest} kind={kind} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  ),
};

export const Tones: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-3">
      <Identifier {...args} tone="neutral" />
      <Identifier {...args} tone="muted" />
      <Identifier {...args} tone="admitted" />
      <Identifier {...args} tone="declined" />
      <Identifier {...args} tone="blocked" />
    </div>
  ),
};

/** A value that is not a digest at all: the component shortens, it never validates. */
export const UnexpectedlyShortValue: Story = {
  args: { value: 'sha256:ab', kind: 'digest' },
};
