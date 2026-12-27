# Cohort Agent — demo dashboard

Read-only view of one node's session state and receipts, and the screen the pitch video is filmed
on. Next.js 15 App Router, React 19, Tailwind 4, Radix primitives (ADR-002).

The design lives here as code: tokens in `src/app/globals.css`, components under
`src/components/`, a story per component covering the states that carry risk. There is no mockup
of this screen anywhere; this is the artefact of record.

- `docs/visual-language.md` — colour, typography, identifier shortening, motion, and the reasons.
- `docs/handoff.md` — what SUP-1249 wires to live node state, and what not to change.

A workspace package of the repository root; install from there.

```bash
pnpm install          # at the repository root
pnpm dev              # the board on fixtures, http://localhost:3000
pnpm storybook        # every component and every state
pnpm design-check     # contrast gate + every story in Chromium + axe + 390px overflow
pnpm typecheck
pnpm build-storybook  # storybook-static/, the browsable component library
pnpm build-review     # review-static/index.html, one self-contained file for review
```

Two rules this app is built on, and they are not style preferences:

- **Nothing is drawn for the camera.** Every value on the screen comes from the node's own
  evidence, policy set, receipts or A2A messages. When a node has not answered, the screen says so
  instead of showing a placeholder.
- **The screen does not outrun ADR-008.** What each outcome proves — and what it does not — is
  fixed there, and the wording in `src/copy/dashboard.ts` is written against it.

Every file under `data/synthetic/` is marked synthetic (ADR-007 item 8) and the dashboard carries
that marker in its persistent header.
