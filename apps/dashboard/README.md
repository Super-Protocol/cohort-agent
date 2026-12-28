# Cohort Agent — demo dashboard

Read-only view of one node's session state and receipts, and the screen the pitch video is filmed
on. Next.js 15 App Router, React 19, Tailwind 4, Radix primitives (ADR-002).

The design lives here as code: tokens in `src/app/globals.css`, components under
`src/components/`, a story per component covering the states that carry risk. There is no mockup
of this screen anywhere; this is the artefact of record.

- `docs/visual-language.md` — colour, typography, identifier shortening, motion, and the reasons.
- `docs/handoff.md` — the design hand-off, and what not to change.
- `../../docs/adr/ADR-009-dashboard-on-live-node-state.md` — where the state comes from and what
  the screen is allowed to claim.

A workspace package of the repository root; install from there.

```bash
pnpm install          # at the repository root
pnpm dev              # against a running node, http://localhost:3000
pnpm storybook        # every component and every state
pnpm test             # the composer, then the design check
pnpm test-unit        # the composer and the read, in Node, in under a second
pnpm test-e2e         # five real nodes, this server, a browser, and a video
pnpm design-check     # contrast gate + every story in Chromium + axe + 390px overflow
pnpm typecheck
pnpm build-storybook  # storybook-static/, the browsable component library
pnpm build-review     # review-static/index.html, one self-contained file for review
```

## Where the screen gets its state

The board subscribes to `/api/board`, which is a stream of composed board states. The server
behind it reads three things and nothing else:

| Source | Why |
|---|---|
| `GET /internal/session` on this Pod's node | this organization's whole session, the inside of its perimeter included |
| `GET /public/status` on this Pod's gate | the inbound half of its verdicts — a caller the gate blocked never reached the node |
| `GET /public/status` on each other organization's gate | their identity, their boundary, and what they verified about others |

`src/lib/board/compose.ts` turns those into the `BoardState` the components take. Two rules
decide everything it does:

- **Every attestation claim is somebody else's verification.** A node cannot check its own
  evidence, so a card is built from the verdict another node reached about the organization it
  describes; the identity and the boundary on it are that organization's own signed pack and
  policy set. An organization nobody has verified yet has no card.
- **Absence renders as absence.** No section is defaulted, nothing is remembered between reads,
  and a stream that drops takes the board with it.
- **And the absence is a state the screen leaves.** `src/lib/board/stream.ts` reopens the stream
  until the node answers, within a second and then at most five. `EventSource` does that itself
  for a dropped connection but not for a refused one — a non-200 status closes it for good — and
  a hostname between `unpublish` and a ready Pod serves exactly that status, which is how a board
  open across its node's restart used to sit on "Node unreachable" with the node serving behind it
  (SUP-1294).

```bash
COHORT_NODE_URL=http://127.0.0.1:8081            # this Pod's node
COHORT_GATE_URL=http://127.0.0.1:8080            # this Pod's gate
COHORT_PEER_STATUS_URLS=https://pharma.example/public/status,…
COHORT_BOARD_ORDER=pharma.example,clinic.example # left to right, for the two-card frame
COHORT_BOARD_POLL_MS=1000                        # how live the board is
COHORT_BOARD_TIMEOUT_MS=2000                     # when a node counts as unreachable
```

## Deploying it

`listing/chart` has a `dashboard.enabled` container and a second Ingress host, off by default:
enabling it changes the Deployment spec and therefore the evidence digest, so it is a decision a
deployment makes rather than a default. `listing/chart/README.md` has the values.

The board hostname serves the inside of the perimeter — counts, model calls, the agent's
conclusion — to anyone who asks, because it renders what `/internal/session` keeps on loopback and
the Ingress has no authentication in front of it. That is deliberate for a stand whose every record
is synthetic; a node handling anything else must put an access control in front of that hostname
(ADR-009, Consequences).

## The recording

`pnpm test-e2e` stands up five real nodes in one process — real gates, real pinned channels, both
Cedar engines, the committed officer-signed packs — serves this app against the Clinic, drives the
storyboard's three outcomes and records the whole thing. It writes
`test-results/video/three-outcomes.webm` and a screenshot per scene, and it is the template the
stage-4 recording (SUP-1252) is built from.

Two rules this app is built on, and they are not style preferences:

- **Nothing is drawn for the camera.** Every value on the screen comes from the node's own
  evidence, policy set, receipts or A2A messages. When a node has not answered, the screen says so
  instead of showing a placeholder.
- **The screen does not outrun ADR-008.** What each outcome proves — and what it does not — is
  fixed there, and the wording in `src/copy/dashboard.ts` is written against it.

Every file under `data/synthetic/` is marked synthetic (ADR-007 item 8) and the dashboard carries
that marker in its persistent header.

`src/fixtures/session.ts` is fixture data for the stories and the design check. Nothing in a
deployment renders it, and a test fails if it reaches the board.
