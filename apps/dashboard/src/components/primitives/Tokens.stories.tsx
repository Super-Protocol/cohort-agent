import type { Meta, StoryObj } from '@storybook/nextjs-vite';

/**
 * The token set itself, as a story, so a review of the palette is a review of the
 * same values the components use rather than of a separate swatch document.
 */
const meta = {
  title: 'Foundations/Tokens',
  parameters: {
    docs: {
      description: {
        component:
          'Semantic tokens in both themes. Every pair rendered here is also checked numerically against WCAG AA by `pnpm design-check` before Storybook is built.',
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj;

const GROUPS: { title: string; tokens: { name: string; fg: string }[] }[] = [
  {
    title: 'Surfaces',
    tokens: [
      { name: 'background', fg: 'foreground' },
      { name: 'surface-1', fg: 'foreground' },
      { name: 'surface-2', fg: 'foreground' },
      { name: 'surface-3', fg: 'foreground' },
      { name: 'perimeter-surface', fg: 'muted-foreground' },
    ],
  },
  {
    title: 'Outcomes',
    tokens: [
      { name: 'admitted-surface', fg: 'admitted' },
      { name: 'declined-surface', fg: 'declined' },
      { name: 'blocked-surface', fg: 'blocked' },
    ],
  },
  {
    title: 'Accent and marker',
    tokens: [
      { name: 'primary-surface', fg: 'primary' },
      { name: 'synthetic-surface', fg: 'synthetic' },
    ],
  },
  {
    title: 'Terminal',
    tokens: [
      { name: 'terminal-background', fg: 'terminal-foreground' },
      { name: 'terminal-background', fg: 'terminal-ok' },
      { name: 'terminal-background', fg: 'terminal-warn' },
      { name: 'terminal-background', fg: 'terminal-fail' },
      { name: 'terminal-background', fg: 'terminal-dim' },
    ],
  },
];

export const Palette: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      {GROUPS.map((group) => (
        <section key={group.title} className="flex flex-col gap-2">
          <h3 className="text-eyebrow font-medium uppercase text-muted-foreground">{group.title}</h3>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
            {group.tokens.map((token) => (
              <div
                key={`${group.title}-${token.name}-${token.fg}`}
                className="rounded-md border border-border p-4"
                style={{ background: `var(--${token.name})`, color: `var(--${token.fg})` }}
              >
                <p className="font-mono text-xs">{`--${token.fg}`}</p>
                <p className="font-mono text-xs">{`on --${token.name}`}</p>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  ),
};

export const Typography: Story = {
  render: () => (
    <div className="flex max-w-prose flex-col gap-4">
      <p className="text-eyebrow uppercase text-muted-foreground">Eyebrow — labels above every value</p>
      <p className="text-xl font-semibold">Panel title — Geist, 600</p>
      <p className="text-base">
        Body — Geist, 400. Prose on this screen is short by design: a line of explanation under a heading, never a
        paragraph a viewer has to read while the voice-over runs.
      </p>
      <p className="font-mono text-base">Mono — Geist Mono. 7f3a 0b1c 2d3e · k=10 · 40–60</p>
      <p className="text-sm text-muted-foreground">Secondary — muted foreground, 14px</p>
    </div>
  ),
};
