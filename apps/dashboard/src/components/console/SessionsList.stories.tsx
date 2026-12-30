import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { product } from '../../copy/product';
import { sessions } from '../../fixtures/product';
import { SessionsList } from './SessionsList';

/** Session ids as a deployment writes them: `s-<organization>`, or `COHORT_SESSION_ID`. */
const NAMED_SESSIONS = sessions.map((session, index) => ({
  ...session,
  id: index === 0 ? 's-qa-1336-rehearsal' : 's-clinic',
}));

/**
 * The session column is the session's id, character for character.
 *
 * It used to be `id.slice(0, 12)`, which is a digest's treatment applied to a name:
 * `s-qa-1336-rehearsal` became `s-qa-1336-re` and the rest of it was reachable
 * nowhere on the screen — no `title`, no tooltip (SUP-1350).
 *
 * Read off the plain rows, which is why `SessionNames` passes no `hrefs`: the link
 * a row opens with prepends `openSession` to the cell as screen-reader-only text
 * (SUP-1344), so a cell's `textContent` is only the id where there is no link. The
 * link branch carries the same value and `Opens` asserts it there.
 */
async function expectSessionIdsWhole({ canvasElement }: { canvasElement: HTMLElement }) {
  const cells = [...canvasElement.querySelectorAll<HTMLElement>('tbody th[scope="row"]')];
  expect(cells.map((cell) => cell.textContent)).toEqual(NAMED_SESSIONS.map((session) => session.id));
}

const meta = {
  title: 'Console/Sessions list',
  component: SessionsList,
  parameters: {
    docs: {
      description: {
        component:
          'The page a person actually lands on. Deliberately a plain table: it is the index, not the story. The empty state says what will put a row here, because a console on a node that has never been asked anything is the common first screen.',
      },
    },
  },
  args: { sessions },
} satisfies Meta<typeof SessionsList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Rows: Story = {
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};

export const Empty: Story = {
  args: { sessions: [] },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};

/**
 * A row that opens the session it names (SUP-1344).
 *
 * The link spans the row, so the whole row is the target and the row is still
 * one tab stop. A session this deployment cannot open — it holds one, and the
 * Session Room is that one — keeps its row and gets no link.
 */
export const Opens: Story = {
  args: { hrefs: { [sessions[0]?.id ?? '']: '/' } },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
  play: async ({ canvas }) => {
    const open = canvas.getByRole('link', { name: new RegExp(product.console.openSession) });
    await expect(open).toHaveAttribute('href', '/');
    await expect(canvas.getAllByRole('link')).toHaveLength(1);
    /* The linked cell is the id too: the row has two renderings of it and only this
       story mounts the second one, so a cut re-introduced inside the `<a>` would
       otherwise pass every test (SUP-1350). */
    await expect(open).toHaveTextContent(new RegExp(`${sessions[0]?.id}$`));
  },
};

/** A session that has not been verified yet. */
export const NotYetVerified: Story = {
  args: { sessions: sessions.map((session) => ({ ...session, verdict: undefined })) },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
};

/** A session id is a name, and the row shows all of it. */
export const SessionNames: Story = {
  args: { sessions: NAMED_SESSIONS },
  render: (args) => (
    <div className="max-w-5xl">
      <SessionsList {...args} />
    </div>
  ),
  play: expectSessionIdsWhole,
};
