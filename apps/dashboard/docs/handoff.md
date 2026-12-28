# Hand-off to SUP-1249 — building the dashboard on live node state

Everything in `apps/dashboard` is finished design: tokens, components, stories, copy. Stage 3 wires
it to the node. This file says what to wire, where the seams are, and what not to change without
coming back to the design.

> **SUP-1249 is done; this file is now the record of what was handed over and what was decided.**
> The wiring itself is `src/server/`, `src/lib/board/compose.ts` and `src/components/board/LiveBoard.tsx`,
> and the decisions behind it are ADR-009. What stage 3 answered is at the bottom, under
> *Answered by SUP-1249*; everything above it is the design as it was handed over, unchanged
> except where it said "SUP-1249 decides".

## What you inherit

```
apps/dashboard/
  src/app/globals.css          design tokens (three layers, light + dark)
  src/app/layout.tsx|page.tsx  Next.js 15 App Router shell; page.tsx is the one fixture import
  src/lib/session.ts           the state contract — the whole hand-off in one file
  src/lib/identifiers.ts       shortening rules (digest 12, hashes 8, ranges, elapsed, UTC)
  src/copy/dashboard.ts        every user-facing string
  src/fixtures/session.ts      FIXTURE DATA, stories only — delete the import from page.tsx
  src/components/…             22 component files, each with a story file next to it
  scripts/check-contrast.mjs   the contrast gate
  docs/visual-language.md      colour, type, shortening, motion, and why
```

Commands, from `apps/dashboard` (or from the root with `pnpm --filter @cohort-agent/dashboard …`):
`pnpm design-check` (contrast + every story in Chromium + axe + 390px, once per theme),
`pnpm typecheck`, `pnpm build-storybook`, `pnpm build-review` (the one-file published review),
`pnpm dev`.

Responsiveness is container-based throughout (`@container` + `@sm:` / `@lg:` / `@5xl:`), because
the same panel is rendered in a 20rem column and across a 1920px frame. Adding a viewport
breakpoint (`sm:`, `lg:`) to a panel is the one change that will quietly break both the layout and
the 390px check.

## Where it sits

`apps/dashboard` is a workspace package of the root (`@cohort-agent/dashboard`), installed from the
root lockfile like every other app. Nx picks up its `build` and `typecheck` scripts; there is no
`test` target yet, and the design check stays out of CI for stage 2 — run it from the root with
`pnpm --filter @cohort-agent/dashboard design-check`. SUP-1249 decides whether it joins `test`.

The `image` workflow matrix does not include `dashboard` and should not until there is a Dockerfile
for it, which is also SUP-1249.

## The state contract

`src/lib/session.ts` is the contract. Every field names, in a comment, the receipt span or pack
value it comes from — `cohort.node.evidence_digest`, `policy.hash`, `cedar.diagnostics`,
`egress.message`, `psi.result_hash`, and so on. If you add a field, add where it comes from; a
field with no source is a field the dashboard would be inventing.

`DemoBoard` takes one `BoardState` and renders it. The transport is yours to choose (the obvious
one is an SSE or polling endpoint on `apps/node` that projects the session's spans). Two rules
the design depends on:

- **`act` is derived from session state, never set by hand.** It is not a slide index. If the
  session stalls, the board stalls with it. A "next scene" control would make the screen a
  slideshow, and the recording's whole claim is that it is not one.
- **Absence renders as absence.** Every component has a state for "the node has not answered"
  (`DemoBoardUnavailable`, `NoPeersYet`, `NoResultYet`, `BeforeItRuns`, `EmptyPerimeter`). Use
  them. Never substitute a placeholder value, and never keep the previous value on screen while a
  node is down.

## Components, and what each one needs

| Component | Path | Needs |
|---|---|---|
| `DemoBoard` | `components/board/DemoBoard.tsx` | `BoardState`; optional frozen `now` |
| `DemoBoardUnavailable` | same file | `reason: 'loading' \| 'unreachable'` |
| `SceneFrame` | `components/board/SceneFrame.tsx` | nothing — 1920×1080 review stage |
| `TrustedChannel` | `components/board/TrustedChannel.tsx` | `active`, `orientation` |
| `DemoHeader` | `components/header/DemoHeader.tsx` | `SessionHeaderState` |
| `UtcClock` | `components/header/UtcClock.tsx` | `startedAt`; `now` only in tests |
| `PinnedDigest` | `components/header/PinnedDigest.tsx` | `name`, `digest`, `cloudBuild` |
| `NodeCard` | `components/nodes/NodeCard.tsx` | `NodeSummary`, optional `outcome`, `showPolicy`, `density` |
| `CedarRuleList` | `components/nodes/CedarRuleList.tsx` | `CedarRule[]`, `approvedBy`, `policyHash` |
| `HandshakePanel` | `components/handshake/HandshakePanel.tsx` | `PeerHandshake[]` |
| `PeerHandshakeCard` | `components/handshake/PeerHandshakeCard.tsx` | one `PeerHandshake` |
| `CedarDiagnosticPanel` | `components/handshake/CedarDiagnosticPanel.tsx` | `CedarDiagnostic` |
| `DigestDiffPanel` | `components/handshake/DigestDiffPanel.tsx` | `observed`, `approved`, optional `DigestDiffLine` |
| `PerimeterView` | `components/perimeter/PerimeterView.tsx` | `PerimeterState`, optional `showConclusion` |
| `PsiExchange` | `components/psi/PsiExchange.tsx` | `PsiState` |
| `PassportScope` | `components/passport/PassportScope.tsx` | `PassportScopeState` incl. `parentScope` |
| `CohortResultCard` | `components/result/CohortResultCard.tsx` | `CohortResultState \| undefined` |
| `VerifyTerminal` | `components/verify/VerifyTerminal.tsx` | `status`, `VerifyLine[]`, `bundlePath` |
| `Identifier` / `IdentifierProvider` | `components/primitives/Identifier.tsx` | `value`, `kind` |
| `OutcomeBadge`, `StepRow`, `SyntheticDataBadge`, `Panel` | `components/primitives/` | see props |

Nothing here is a shared library component: the repository has one front-end, so these live next
to the feature. If a second front-end appears, `Identifier`, `OutcomeBadge`, `StepRow` and `Panel`
are the four with no product knowledge and would move first.

## Where the data has to come from, specifically

- **`DigestDiffPanel.diff`** — the one changed line of the Lab C listing version. It is a build
  fact, not a runtime one: the node cannot diff two images. Supply it from the listing metadata
  (`listing/versions/labc/app.yaml` names the version; the line is
  `packages/egress/src/rules/k-threshold.ts`). The field is **optional** in the contract and the
  panel renders without it, saying so in one line — the digest mismatch alone is the verifiable
  part, and a reconstructed diff is the one thing this screen must not show.
- **`CrossingMessage.direction`** — `out` from `egress.message`; `in` from the gate's inbound A2A
  receipt for the admitted message. Both are needed: `CohortCriteria` crosses into the Clinic
  before the local agent runs, so a perimeter populated from egress alone would report an empty
  boundary during the whole question scene. `k` and `width` are outbound-only.
- **`PerimeterState.agentConclusion`** — the agent's own conclusion, in its own words. This one is
  **node session state, not a receipt**: `agent.model.call` carries `prompt.hash` and
  `completion.hash` and no text, by design. Expose it from the node's session, keep it inside the
  perimeter (it is never an egress field), and leave the caption that says `verify` does not check
  it — the screen is explicit about which of its lines are provable and which are reported.
- **`VerifyTerminal.lines`** — the CLI's own stdout, classified by the CLI. The component does not
  compose lines. Give `verify` a `--json` line mode in SUP-1250 and map it; do not reformat prose.
  A claim `verify` could not prove arrives as `not proven`, never as a missing line.
- **`PerimeterState.inside`** — counts, from the node's own spans. Bars are scaled to the largest
  count in the list, so a single item renders as a full bar; that is correct, not a bug.
- **`PsiState.selfSizeBucket`** — the bucket from `psi.input_size_self_bucket`, never the exact
  size. The note under the panel says sizes are inferable from message lengths; keep it.
- **`PerimeterState.nodeHostname`** — the board matches a perimeter to its node card on this,
  not on the display name, so the `question` act shows the boundary of the node whose perimeter is
  on screen. Fill it from the node's own hostname.
- **`SessionHeaderState.speedFactor`** — set it only while a segment is genuinely sped up. The
  storyboard uses the indicator in exactly one scene, and an indicator that is always on is a lie
  about the other scenes.

## Things not to change without coming back

- The three outcome colours and their glyphs, and the absence of a colour for `ERROR`.
- The wording of the BLOCKED payload line, the DECLINED diagnostic and the model-signer note —
  those three are bounded by ADR-008, not by taste.
- Digest shortening at 12 characters. It matches `digest12` in the SPIFFE ID on purpose.
- The synthetic-data marker's place in the persistent header.
- Mono for every machine-produced value.

## Two things to tell the Videographer

**Q6 is closed.** SUP-1258 puts both recording clouds on the same API build, so the two header
digests are equal **by design**, and the cloud build stays next to each one — that label is what
makes two identical values read as a fact rather than a mistake. Nothing to decide; the
`DifferentCloudBuilds` story in `PinnedDigest.stories.tsx` shows what the other case would look
like if a cloud ever drifts.

**Scene 1 crop.** The two cards sit in the middle of the 1080 frame with empty space above and
below, because the frame is one capture and the cards are centred in it. The crop is the
Videographer's to take.

## Still open for Denis

Whether the raw synthetic notes themselves scroll inside the perimeter frame during the question
scene. The data is labelled synthetic so it is allowed, and it would make "the agent is reading
unstructured text" literal instead of implied; against it, moving text under a voice-over competes
with the conclusion line, which is the hinge of the scene. The conclusion line is in either way.
Not implemented pending his call.

## Answered by SUP-1249

**Where the state comes from.** Two documents per node, defined in
`packages/schemas/src/session.ts` and described in ADR-009: `GET /public/status` on the gate,
which an organization publishes, and `GET /internal/session` on the node, which carries the inside
of the perimeter and reaches the dashboard container of the same Pod and nothing else. The
dashboard also reads its own gate's public status, because the inbound half of a session's
verdicts is the gate's: a caller it blocked never reached the node.

**The transport is a stream.** `/api/board` is a server-sent event stream; the server reads the
nodes on an interval (`COHORT_BOARD_POLL_MS`, 1s by default) and sends a board only when it
changed. The node addresses stay on the server, the browser holds one connection for the session,
and a stalled session produces a quiet stream.

**`act` is derived**, as the design requires: `proof` > `result` > `exchange` > `labs` > `question` >
`organizations`, each read from what the session has done. There is no control that advances it.
`exchange` and the direction-blind reading of `CohortResult` are SUP-1277's: a run in flight is an
act, so `running` is reachable and a laboratory's board draws the one thing it did, and the answer
counts whichever way it crossed, so the sponsor that receives it reaches the same act as the Clinic
that sent it.

**Absence is enforced, not remembered.** `DemoBoardUnavailable` is rendered whenever the node
cannot be read, including after a stream drops with a board already on screen — there is a story
for that case (`Board/LiveBoard`, `StreamDropped`) and it is in the design check.

**A card is only drawn for an organization somebody has verified.** A node cannot check its own
evidence, so the three claims on a card — fresh evidence, hardware-bound signer, a live channel —
come from another node's verdict, and the digest on the card is the one a peer observed. This is
the one place the design and the data had to meet in the middle, and ADR-009 item 2 is the
result: scene 1 is true only after Pharma and the Clinic have verified each other, which is what
the end-to-end test drives.

**`CedarRule.text` is an officer-signed annotation.** Every Cedar policy now carries
`@summary("…")`, the loader refuses a set without one, and the line on the card is the officer's
own — part of the Cedar AST, under the same meaning hash as the rule it describes.

**The test target.** The design check joined `test`: `pnpm test` runs the composer's unit tests
and then every story in Chromium with axe, in both themes, and CI installs the browser for it. The
end-to-end suite is a separate target (`test-e2e`) and a separate CI step, because it stands up
five nodes and a server.

**The image, and the chart.** `apps/dashboard/Dockerfile` builds the Next.js standalone output;
`dashboard` is in the `image` matrix of both workflows, and its smoke test starts the server and
asks it for `/api/healthz` rather than importing a module. The chart gained a `dashboard.enabled`
container and a second Ingress host, **off by default**: enabling it changes the Deployment spec
and therefore the listing version's evidence digest, so a deployment that serves a board is a
different measured version from one that does not. With it off the render is byte-identical, and
the chart tests render the enabled case as its own golden.

**One design file changed.** `normalizeDigest` in `src/lib/identifiers.ts` now strips the
`sha256/` framing the application actually writes, and lower-cases only a hex digest: a live
policy hash was reaching the screen as `sha256/8`, and lower-casing base64url would have printed a
value nobody signed. Shortening lengths are untouched.

**For the recording (SUP-1252).** The board the Videographer films is the Clinic's: set
`dashboard.enabled`, give it a hostname of its own, and point `dashboard.peerStatusUrls` at
Pharma's gate. The `COHORT_BOARD_ORDER` for the storyboard's scene 1 is Pharma then the Clinic.
The digest of that deployment is not the digest of a node without a board, which is SUP-1251's to
declare.

**Still open for Denis**, unchanged: whether the raw synthetic notes scroll inside the perimeter
frame during the question scene. The perimeter is wired for either answer — the conclusion line
comes from node session state, and the notes would be a second element next to it.

**The PSI panel reads SUP-1246's receipts.** `psi.run` is written once, when a run is over, and
carries the protocol, the library, this side's input size as a bucket, the result's hash and which
half of the two-message protocol the node ran. Progress is the `PsiRound` messages that crossed,
which have receipts of their own, and how many rounds the protocol has comes from `PSI_ROUNDS` in
`@cohort-agent/psi` — from the code the node runs, not from the screen. `peerSizeBucket` stays
empty: a peer's input size is on that peer's receipt, which this board does not read.

**`PsiState.matches` is perimeter state, not a receipt attribute.** The cardinality is the number
the egress gateway rounds and thresholds before it may leave, so `psi.run` carries its hash and
nothing else (architecture 5.4). It reaches the screen the way the agent's conclusion does, from
the node's own session, and the public status document has no field for it.

**What is wired but has nothing to show yet.** `PerimeterState.inside`, `agentConclusion`,
`modelCall` and `PassportScopeState` are read the way ADR-006 section 7 names them, and the board
renders their absence until SUP-1247 and SUP-1248 produce them. `CohortResultState` and the
`verify` terminal have no producer at all yet: the result is SUP-1248's and the CLI's `--json` line
mode is SUP-1250's, as this file asked.
