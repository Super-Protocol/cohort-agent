# Hand-off to SUP-1249 — building the dashboard on live node state

Everything in `apps/dashboard` is finished design: tokens, components, stories, copy. Stage 3 wires
it to the node. This file says what to wire, where the seams are, and what not to change without
coming back to the design.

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
