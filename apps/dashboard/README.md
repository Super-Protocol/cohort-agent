# Cohort Agent — the application

The screens a person uses, and the screen the pitch video is filmed on, read-only against one
organization's own node. Next.js 15 App Router, React 19, Tailwind 4, Radix primitives (ADR-002).

| Route | Screen |
|---|---|
| `/` | **Session Room** — one session as it happens: perimeters, channels, the four checks, the sealed exchange, the answer |
| `/console` | **Organization console** — the boundary this organization signed, and who may ask it |
| `/sessions` | every session this organization took part in |
| `/receipts` | the verdict, the ten checks, and every receipt of this session |
| `/receipts/transcript` | the `verify` run as the CLI printed it, in the camera form (SUP-1287, SUP-1339) |
| `/audit` | the audit board of SUP-1245/SUP-1249 — the panel an engineer reads, on the same node |

`docs/product-ux.md` is the design of record for the first five (SUP-1309); `docs/node-contract.md`
is what they read from a node.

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

## Where the screens get their state

The product surface subscribes to `/api/product` and the audit board to `/api/board`; both are
streams of states the server composes from the node. The server reads three things for the board,
and four documents more for the product surface (`docs/node-contract.md`, served by SUP-1313):

| Source | Why |
|---|---|
| `GET /internal/session` on this Pod's node | this organization's whole session, the inside of its perimeter included |
| `GET /public/status` on this Pod's gate | the inbound half of its verdicts — a caller the gate blocked never reached the node |
| `GET /public/status` on each other organization's gate | their identity, their boundary, and what they verified about others |

`src/lib/board/compose.ts` turns those into the `BoardState` every screen takes, and
`src/lib/product/compose.ts` turns the four product documents into the rail, the receipts list,
the sessions list and the verdict. Two rules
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
COHORT_VERIFY_REPORT_PATH=/anchor/verify.json    # a verify report, if one was produced
COHORT_VERIFY_REPORT_URL=https://…/verify.json   # …or where to read it from
```

## The verdict

Receipts and Verify renders a `cohort-agent verify --json` report; it does not produce one.

```bash
cohort-agent verify <bundle> --trust <anchor> --json > verify.json
```

Two reasons, and both are about the claim the screen makes:

- **The screen says the bundle was checked "on a machine that was not part of the session".** The
  dashboard container shares a Pod, a filesystem and a lifetime with the node that wrote the
  receipts. A verdict it computed would make that line false on the one screen whose whole job is
  not being taken on trust.
- **`apps/verify` is the only package allowed to carry the BUSL-1.1 attestation code** (ADR-002,
  SUP-1260), and CI fails the build if it reaches the production closure of a service image —
  `@cohort-agent/dashboard` is on that list (`.github/scripts/check-busl-closure.sh`).

So a run outside this deployment — the recording host, CI, an auditor's laptop — produces the
report and the chart hands it over as a file or a URL. The screen states that it was checked
elsewhere and names the anchor, and **a report about another session is not rendered**: a verdict
is about one bundle, and a bundle is one session. Until a report arrives the banner says there is
none, and the receipts are shown either way — the bundle they came from is served by the node, so a
reader who does not want to take the report on trust runs the same command over it.

### Two transcripts, and which one `/receipts/transcript` shows

The report carries the transcript twice, and the difference is the frame (SUP-1339):

- `camera` is the form the CLI prints to a terminal — at most 24 lines of 100 characters, the
  enumerations folded whole to the line their step wrote for the set. It is what
  `/receipts/transcript` renders, because that screen is the closing shot of the demonstration and
  `SceneFrame` hides what does not fit without saying so.
- `lines` is the long form `--verbose` prints: every finding of every step, every digest, span id
  and key in full. Sixty-odd lines, past the bottom of a 1080 frame, and exactly what a reader
  copying a value out of the report needs — so it is one action away on that screen ("Every
  finding") rather than gone.

Which one is shown is a decision this app makes; neither is a transcript it composes. The fold
rules live in `apps/verify` with the rest of the package the BUSL closure keeps out of this image,
so a report from a CLI older than `camera` is rendered as the long transcript it is, with the screen
saying so — never passed off as the form that fits the frame.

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
Cedar engines, the committed officer-signed packs — serves this app against the Clinic and records
a browser against it:

- `e2e/product-scenes.spec.ts` drives the whole arc from one `openingAct` and films the Session
  Room through it, one scene per act (`test-results/product-video/product-scenes.webm`);
- `e2e/three-outcomes.spec.ts` does the same for the audit board at `/audit`, and is the template
  the stage-4 recording (SUP-1252) was built from.

A story cannot catch what these do: the first run of the product scenes found that the Session
Room selected its columns by roles no organization pack has ever carried, and that every
identifier on the console threw outside the tooltip provider the Storybook decorator supplies
(SUP-1312).

## The QA sweep

`e2e/qa-sweep.spec.ts` is the sweep QA runs over the whole application (SUP-1314): every
storyboard-v4 product scene and every screen a person opens, one theme and one viewport per run,
with a video per scene, a screenshot per beat and a `findings.json` of everything it noticed but
did not fail on. It is **off unless `QA_SWEEP=1`** — it is a QA run with its own artefacts, not a
gate, and CI's `test-e2e` step is unchanged by it.

The same file drives both places the application runs (`e2e/qa-target.ts`), so a cloud pass is not
a fork of the host one:

```bash
# five real nodes here, the production build over them
QA_SWEEP=1 QA_WIDTH=1920 QA_HEIGHT=1080 QA_THEME=light \
  pnpm exec vitest run --project=e2e qa-sweep

# the deployments, observed — /internal/* is loopback, so the sweep waits rather than drives
QA_SWEEP=1 QA_TARGET=remote QA_BASE_URL=https://<board> QA_HOSTS=<host,host,…> \
  QA_SESSION_ID=s-cohort QA_TRUST_DIR=<the anchor published for these deployments> \
  pnpm exec vitest run --project=e2e qa-sweep
```

`QA_TRUST_DIR` is the anchor published for **the deployment set being swept**, not a
constant: every deployment mints its own officer key, so `recordings/2026-12-28/anchor`
verifies the 2026-12-28 recording and refuses any later set — correctly, with
`trust section of … is signed by a key this anchor does not publish`.

On both targets `verify` runs **outside** whatever it is checking — over a bundle assembled from
the five gates on a stand, and over `verify --from <hosts>` on a deployment — because that is the
claim the verdict screen makes. The full variable list is in the file's own header.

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
