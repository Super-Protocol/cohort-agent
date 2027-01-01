# Cohort Agent — product UX (SUP-1309)

The hi-fi design of the three areas a person uses: the **Session Room**, the **Organization
Console**, and **Receipts and Verify**. It replaces the audit panel in `docs/visual-language.md`
as the design of record for the screens; the token architecture, the shortening rules and the
three outcome colours in that note are unchanged and still apply.

The artefact is the code in this directory: the tokens in `src/app/globals.css`, the components
under `src/components/room|console|receipts`, the copy in `src/copy/product.ts`, and the stories
that show every state. This file says what was decided and why.

## Why it was redesigned

Denis rejected pitch video v2 on 2026-12-29: *"nothing is understandable, what are we showing"*;
the application looked like *"placeholder cards, not a real application, cropped fragments"*.
Three things were true of the audit board and are not true of this one:

1. **The identifiers were the content.** Hostnames and digests in the largest type; what happened
   underneath them, or missing.
2. **Nothing was drawn between the cards,** so nothing on screen said that two organizations are
   separate, or that something crossed from one to the other.
3. **One act at a time.** Each scene replaced the last, so the shape of the session was never
   visible and two thirds of every frame was empty.

## The five shapes

The whole model is carried by five shapes, and the 3D explainer (SUP-1310) uses the same five.

| Shape | Means | Rule |
|---|---|---|
| **Perimeter** | One organization's enclave; the room its agent works in | Everything an organization owns is drawn inside its wall. Nothing is drawn in the gaps. |
| **Channel** | The verified connection between two perimeters | Dotted grey until both sides have verified each other, solid and flowing after, cut in red when a handshake stopped. |
| **Envelope** | A typed A2A message — the only thing that can cross a wall | Born inside, stamped at the wall, carried on the channel. It names its schema, always. |
| **Four checks** | The handshake | In order. A check that never ran is neutral, never red. |
| **Sealed tokens** | Bytes nobody can read — PSI rounds, blinded identifiers | They never resolve into glyphs, at any zoom, in any frame. |

## The glossary — eight terms, locked

Decided by Denis and the CEO on 2026-12-29 and enforced in `src/copy/product.ts`:

**perimeter · boundary · channel · envelope · four checks · sealed · passport · receipt**

Nothing goes on screen that is not on that list without the list changing first. Two rules travel
with it: *bolts* is a design metaphor and never reaches a reader, and business-facing copy says
"confidential hardware" and "cryptographic proof", never TEE or attestation. That is why the four
checks read **Fresh proof · Genuine confidential hardware · Approved version · Both rules agree**
on the product surface while `src/copy/dashboard.ts` keeps the engineering wording for the audit
board.

## A node knows its own inside and nothing of anyone else's

The one structural decision behind the Session Room. A node holds its own records, its own agent
and its own boundary; of every peer it knows only what the protocol told it — identity, the four
checks, the channel, and the envelopes that crossed. So the screen shows **one perimeter from the
inside and every other from the outside**, and the screen that gets filmed is the clinic's, because
the clinic is the hub of the storyboard.

The first concept draft drew the sponsor's own records inside the sponsor's wall. It would have
been a prettier frame and an invented one.

## The composition

```
┌ top bar ─────────────────────────────────────────────────────────────┐
├ act header — one narration-ready sentence ───────────────────────────┤
│  requester  │ channel │   this node   │ channel │      peers         │
├──────────────────────────────────────────────────────────────────────┤
│  session timeline — one entry per receipt, the whole session at once │
└──────────────────────────────────────────────────────────────────────┘
```

**The act never swaps the frame out.** Only the column widths change between acts, and they
animate (`.act-transition`). Nothing unmounts, nothing is replaced: that is what removes the
"cropped fragments" reading — the attention moves, the frame does not.

| Act | requester / node / peers | What the frame is about |
|---|---|---|
| `opening`, `question` | 26 / 52 / 25 | The agent working inside its own perimeter |
| `laboratories` | 22 / 32 / 49 | One question, three boundaries, three outcomes |
| `exchange` | 30 / 48 / 25 | The sealed count |
| `answer`, `proof` | 39 / 42 / 23 | The range that reached the sponsor |

The act header is written to be *said*: SUP-1311 narrates the video from exactly these sentences,
so the line on screen and the voice-over are one sentence rather than two descriptions of one
picture (Denis, 2026-12-29).

## Breakpoints

1920 × 1080 is the recording. 1440 × 900 is a laptop, and it keeps the same composition and the
same type scale — it folds the third tier of detail (`@max-stage/room:hidden`, container query at
`--container-stage: 100rem`) instead of shrinking anything:

- the requester's four-check strip and the question that started the session,
- the laboratory details disclosure and the four check *names* (the row keeps its order and colours),
- the model endpoint, the records service and the passport row.

The Session Room is the only fixed stage, because it is filmed. The console and the receipts view
are documents: on a laptop they scroll, every scroll region is reachable by keyboard
(`role="group"` + `tabIndex`), and nothing is cropped without a way to reach it.

## Motion

Motion is used for exactly one purpose: to show that something crossed a boundary. Nothing
decorative moves. Every duration and easing is a token in `globals.css`, shared with SUP-1310 so
that a shape crossing a boundary moves at the same speed in the product and in the video.

| Token | Value | Used by |
|---|---|---|
| `--motion-fast` | 160ms | an envelope appearing, the gate stamping it |
| `--motion` | 240ms | a conclusion arriving, a perimeter lighting up, the answer landing |
| `--motion-slow` | 420ms | the act change (column widths only) |
| `--motion-travel` | 520ms | an envelope crossing a channel |
| `--motion-breath` | 2200ms | the agent thinking |
| `--ease-out` | `cubic-bezier(.22,.61,.36,1)` | anything that arrives |
| `--ease-inout` | `cubic-bezier(.4,0,.2,1)` | anything that is continuous |

| Moment | What moves |
|---|---|
| Agent is thinking | `.animate-agent-breath` on the core, `.animate-agent-pulse` on the ring. The only thing on the frame moving on its own. |
| Agent concludes | The conclusion rises into place and stays there for the rest of the session; the orb settles (`settled`, no breath). |
| A message is born | The envelope fades in **inside** the perimeter, at the wall it will cross. |
| The gate stamps it | The stamp appears on the chip; the wall flashes to the channel colour once. |
| It crosses | `.animate-envelope-travel` carries the chip along the channel; only a live channel ever carries one. |
| A handshake runs | Four checks resolve in order, 180ms each, 90ms apart. A check that fails turns red; the ones after it stay neutral. |
| ADMITTED | The peer wall turns to the channel colour, the halo fades in, the channel goes solid. |
| DECLINED | The wall turns amber; the channel stays dotted — the two **did** verify each other. |
| BLOCKED | The channel is cut: the red cap draws outward from the centre. The peer perimeter never lights. |
| The sealed exchange | Both token columns stream; the centre tile counts up to the cardinality. Tokens never resolve into anything readable. |
| The answer lands | `.animate-answer-land` — once, never looping. |
| The act changes | `.act-transition` on the band's `grid-template-columns`. Nothing else. |
| Reduced motion | Every animation above collapses to its end state (`globals.css`, unchanged since SUP-1245). |

## The node serves receipts; the glossary serves sentences

Decided by the CTO on 2026-12-29, and it is why `src/lib/room.ts` has two kinds of type in it.

`SessionReceipt` is the **wire**: one entry per receipt this node wrote, ordered by receipt end
time then span id, carrying the span name verbatim and only the typed attributes a sentence may
interpolate — `peer`, `outcome`, `schema`, `direction`. No English, no state, and no entry for
anything that has not happened.

`SessionEvent` is the **view model**: what `sessionEventsOf` rendered out of those receipts using
the templates in `src/copy/product.ts`. It folds consecutive receipts of one span name into
`× n`, interpolates an attribute only when every receipt in the group agrees on it (three
outcomes fold into "3 peers answered" and never into one peer's verdict), marks the last row `now`
and the acts still ahead `next`, and renders a span name it has no template for **raw** rather
than guessing.

Two reasons it is that way round: the copy stays in the one file the Videographer works from
(SUP-1310), and no English goes into the measured node image, where a copy edit would change the
image digest and re-pin the listing (SUP-1292). The agent's own conclusion stays the one
node-authored sentence in the product.

The rail is a **window** onto the end of a session — a real session writes more receipts than a
rail has room for — and it says how many it left behind (`4 earlier receipts`) rather than
dropping them quietly. The whole list is the Receipts view's job.

## Receipt-truth

Every value on these screens is a field of `src/lib/session.ts` — the contract SUP-1249 already
built — with the additions in `src/lib/room.ts`, each of which is a projection of receipts a node
already writes. The rules that constrain the screens:

- **The pre-rounding count (47) is rendered inside the requester's own wall and nowhere else.**
  The clinic is the PSI client and legitimately knows it; the sponsor never sees it, and the tile
  says so on its face (`product.sealed.insideThisPerimeter`).
- **The agent's conclusion keeps its caveat in every state, and stays on the frame once it
  exists.** It is node session state, not a receipt attribute and not a moment: receipts carry the
  hash of each model call and never its text, so `verify` does not check the sentence. The room
  drew it only while the act was `question`, and in a real run the agent concludes *because* it
  needs a laboratory — the first handshake moves the act on in the same instant, so the sentence
  lived for less than one poll interval and was gone from the finished room (SUP-1341). It now
  keeps its place through the laboratories, the exchange and the answer, at the body scale once
  the frame is about them, and the three-second hold scene P3 wants is the camera's to take.
- **A peer's boundary is never shown before its handshake.** Before contact a laboratory shows
  only the four checks that are about to run.
- **The outcome sentence is keyed on the check that stopped the handshake** (`reasonOf`), never a
  constant per outcome: a peer blocked at the proof does not read "running an unapproved version",
  and a DECLINED peer's line interpolates its own counter-proposal against the passport's ceiling.
  Where there is no template for the case, the engine's own `diagnostic.reason` is rendered
  instead of a sentence of ours.
- **The model endpoint is "verified" because the node called it.** `agent.model.call` carries the
  endpoint's digest and signer binding; with no such span there is no claim to make.
- **Span names are the ones in `packages/receipts/src/attributes.ts`**, in the fixtures too. There
  is no `psi.round` receipt (a round is an `egress.message` carrying a `PsiRound`; `psi.run` is
  written once, when the run is over) and no `agent.records.read` (what was read is the
  `agent.notes_read` attribute on `agent.model.call`).
- **BLOCKED says what crossed.** "Stopped before any data moved", never "nothing crossed": the
  handshake metadata did cross (ADR-008).
- **The answer is never re-bounded.** `AnswerCard` renders the gateway's own band or its
  suppression marker, and computes neither.
- **`ERROR` is never a channel state.** A configuration fault must not look like a privacy
  decision (ADR-003).
- **Receipts and Verify states what it does not check.** A proof surface that only listed its
  successes would be the one screen where a reader could not tell how far the proof reaches.
- **No verdict is not an empty screen** (SUP-1355). A live node says what its session is doing —
  `Session running · 47 receipts written so far`, `Session ended · 68 receipts written` — with the
  count read off the receipt list beside it and every seal still grey. "No verify run yet" is the
  picture of this screen with no node behind it, and nothing else. After the session, the verdict
  arrives through `Load a verify report`: the JSON of a run on another machine, read in the browser
  with no redeploy, and refused in one line if it is not a verdict over the session in front of the
  reader.

## Hand-off

### New on the contract — for SUP-1313

`src/lib/room.ts`, each one a projection of receipts the node already writes, none of them a new
fact:

| Type | What the node must serve | Source |
|---|---|---|
| `SessionReceipt[]` | one entry per receipt this node wrote, ordered by end time then span id: `spanId`, `name` verbatim, `at` (ISO 8601 UTC), and `peer` / `outcome` / `schema` / `direction` where the span has them. **No text, no state.** | the receipt bundle |
| `SessionSummary[]` | the sessions list: `end` (`range` / `suppressed` / `none`) and the `outcomes` counts, because a session with three laboratories has three outcomes and one result | session bundle manifests |
| `VerifyCheck[]` | the ten steps and their state | `verify`'s own step ids |
| `ReceiptGroup[]` | receipts grouped by act, attributes verbatim | the receipt bundle |
| `BoundarySlot[]` | the values in the boundary sentence | the signed Cedar set |

The sentences are this frontend's (`sessionEventsOf` + `src/copy/product.ts`), not the node's. A
span name the frontend has no template for is rendered raw — a node that starts writing a new span
never needs a frontend release before it can tell the truth.

### Components — for SUP-1312

| Component | File | Data |
|---|---|---|
| `SessionRoom` | `components/room/SessionRoom.tsx` | `BoardState` + `SessionEvent[]` (from `sessionEventsOf(receipts, act)`) |
| `Perimeter`, `PerimeterHead/Body/Boundary` | `components/room/Perimeter.tsx` | tone, state, label |
| `AgentOrb`, `Agent` | `components/room/AgentOrb.tsx` | `waiting | thinking | settled` |
| `SealedTile` | `components/room/SealedTile.tsx` | `PerimeterItem` |
| `EnvelopeChip` | `components/room/EnvelopeChip.tsx` | `CrossingMessage` |
| `FourChecks` | `components/room/FourChecks.tsx` | `HandshakeStep[]` via `checkStatesOf` |
| `Channel` | `components/room/Channel.tsx` | derived by `channelStateOf` |
| `PeerPerimeter` | `components/room/PeerPerimeter.tsx` | `PeerHandshake` + `reasonOf(peer, passport.scope)` |
| `SealedExchange` | `components/room/SealedExchange.tsx` | `PsiState` |
| `AnswerCard` | `components/room/AnswerCard.tsx` | `CohortResultState` |
| `SessionTimeline` | `components/room/SessionTimeline.tsx` | `SessionEvent[]` — rows with no `text` render their span name raw |
| `ActHeader`, `SessionTopBar` | `components/room/…` | `ActId`, `SessionHeaderState` |
| `OrganizationConsole` | `components/console/OrganizationConsole.tsx` | `NodeSummary`, `BoundarySlot[]`, Cedar text, peers |
| `BoundarySentence`, `PolicySource`, `PeerTable`, `SessionsList` | `components/console/…` | as above |
| `ReceiptsScreen`, `VerifyVerdict`, `VerifyClaim`, `CheckList`, `LoadReport` | `components/receipts/…` | verdict or the session's own claim, `VerifyCheck[]`, `ReceiptGroup[]` |

Every one of them has a story next to it covering the states that carry risk — empty, loading,
error, long text, overflowing number, and the laptop width. The design check (`pnpm design-check`)
mounts all of them in Chromium in both themes with axe as an error, and the contrast gate checks
112 token pairs.

### What this PR deliberately does not do

- **It does not swap the running dashboard.** `src/app/page.tsx` still renders the audit board, so
  the screen that is filmed today keeps working until SUP-1312 replaces it. The new components sit
  beside the old ones and are driven by stories.
- **No node changes.** `SessionEvent` and the console's write path are SUP-1313's.
- **No mobile layout.** 1920 and 1440 are the two sizes.

## What SUP-1312 changed in the design (and why)

The wiring is `docs/node-contract.md`; these are the four places where the design as built in
SUP-1309 did not survive contact with a node, each found by `e2e/product-scenes.spec.ts` on its
first run and none of them findable from a story.

1. **The parties are placed by the protocol, not by role.** The Session Room selected the
   requester and the laboratories by the roles `pharma` and `lab`; a pack's `trust.boundary.role`
   says `sponsor`, `clinic` and `laboratory`, and a pack says nothing at all about what its
   *peers* are. So the split is now `BoardState.requester` (the peer whose handshake came
   inbound) and `BoardState.peers` (the ones this node asked), which is what the node actually
   knows, and a role is only the line under a name — replaced by the relation where none was
   published.
2. **`BoardState.self`.** An organization card's claims are another node's verification, so there
   are no cards until someone has verified someone. The node's own perimeter and the console's
   header are drawn from its own signed pack instead, which carries none of the three fields only
   a peer may assert.
3. **The three screens mount `IdentifierProvider` themselves.** Every `Identifier` is a Radix
   tooltip trigger, and the Storybook decorator supplies the provider — so the stories were green
   while the console crashed to a blank page on its first digest.
4. **A `handshake.outcome` receipt draws that peer's own four checks**, or none. The design code
   drew four passes under every outcome, which under a BLOCKED one asserts the opposite of the
   receipt it sits on.

Three states the design had no frame for are now drawn rather than left blank — a rail with no
receipts in it, a receipts view before any run, and a boundary whose sentence the node has not
served — and two actions that would write say where the writing happens instead: a boundary
change is a newly signed policy set, and `verify` runs on a machine that was not part of the
session.

Two things the Session Room gained, both from the copy this design already had: the second action
on the top bar (`room.receiptsAction`), and the transcript screen behind `verdict.transcript`.

## The Design Engineer's pass on the merged application (SUP-1334)

Presentation only: no change to data, to contracts or to receipt-truth. Four parts, and the
frame-by-frame sign-off that produced them is on the pull request.

### The Videographer's kit, in the Session Room's asset slots

The five shapes of SUP-1310 v1.3 (`perimeter.svg`, `agent.svg`, `envelope.svg`, `four-checks.svg`,
`sealed-tokens.svg` and `cohort-visual-language.css`) are now the forms the product draws, so a
viewer who learns the language in the 22-second explainer meets the same objects in the app:

| Shape | What changed | Where |
|---|---|---|
| **Perimeter** | A **palisade** — the wall you can see through — painted across the floor, and a **plinth** under it, which is the confidential hardware. There is no second box inside a perimeter (SUP-1310 v1.2 retired the enclave). | `--palisade`, `--plinth`, `.perimeter-palisade`, `.perimeter-plinth` |
| **Agent** | The core is lit **from inside** — a falloff, not a lamp — and three motes orbit it at the kit's own rate while it works. Denis chose the glowing core over the drawn robot on 2026-12-29; this is that same object at the explainer's intensity. | `--agent-glow`, `--motion-orbit`, `.animate-agent-orbit` |
| **Envelope** | The chip leads with the kit's card: **three bars, never prose**. A sealed envelope draws dots in their place. | `EnvelopeChip`, `Channel` |
| **Four checks** | An outcome is **the check a handshake stopped at**, so that check is ringed — once for a refusal, twice for a handshake that stopped before the boundary. Colour was carrying this alone, and colour is the one channel a viewer may not have. | `--motion-ring`, `.animate-check-ring` |
| **Sealed tokens** | **Dots, never bars.** A bar is the shape a readable field has, and a sealed token has nothing on it to read. | `.sealed-tokens` |

The palisade also does the work the blank frames needed: the space inside a wall now reads as a
floor with a surface rather than as a half-empty card, which is what the explainer's own wide
shots look like.

### The receipt is a document

A sheet, text-like strokes, a seal mark and a drawn edge (`ReceiptDocument`), in the Session Room
timeline, in the Receipts list and detail, and under the verify verdict. Two rules travel with it:

- **The strokes are never glyphs.** They are a background pattern at a size no zoom resolves. A
  receipt's actual bytes are the third column of Receipts, where they are the content; drawing
  fake text next to real attributes would be the one place this product invented something.
- **Grey while it is only claimed, green once verify has read it.** A node writing a receipt is a
  claim; `verify` running on a machine that was not part of the session is what makes it a fact.
  A tile only seals green under a `VERIFIED` verdict — under `INCOMPLETE` or `NOT VERIFIED` the
  screen does not know which receipts survived, so none of them does.

### What the design draws in the blank areas of the opening frames

Both named frames — `product-1-opening.png` and `product-2-verified.png` — are the **opening act**,
and the opening act is the one act SUP-1309 never drew a story for. That is why it reached the
camera unexamined. Three answers, in the order they matter:

1. **The right-hand column should draw the peers the node's own pack names.** This is not new
   design: it is the frame `SessionRoom.stories.tsx → Question` already draws — laboratories with
   no outcome and four checks about to run, which is the state `PeerPerimeter` was built for. The
   node holds that list before it has contacted anybody, and the console already puts the same
   three on screen under "Who may ask". The built room keys its peers on handshakes instead, so
   until one exists it draws nobody. Fixing it needs the pack's peer list in the Session Room's
   payload, which is a wiring change and therefore not this PR's to make.
2. **The left-hand column: nothing is right.** A node does not know who is about to ask it. A
   placeholder sponsor would be the one invented thing on a screen whose whole claim is that it
   invents nothing. The composition should give that column's width back until an inbound
   handshake arrives and let the band animate it open — a width change, which is the one thing an
   act is already allowed to do.
3. **"Stays inside" now has the sentence its neighbour always had.** `Nothing has been read yet.`,
   the mirror of `Nothing has crossed yet.` An eyebrow with nothing under it is a hole.

(1) and (2) are visible changes with no agreed design behind them, so they are published as the
`Opening` and `OpeningWithThePack` stories and put to Denis rather than shipped. (3) is the
design's own rule — draw it rather than leave it blank — applied where it had been missed.

### Two cropped things, fixed

- **`CohortResult` was cut off by the floor of the Clinic's own wall** in the answer act at
  1920 × 1080: the perimeter's body scrolls, and the column had outgrown it.
- **The travelling marker rode out of its channel** and sat half-cropped on the Clinic's wall. A
  box of text is wider than the 8 rem lane it travels. The kit's answer is better than clipping
  it: an envelope crossing a channel is drawn as an envelope, and it names its schema once it is
  inside a wall, on the chip that is already there.
- **An envelope chip read `LabRequest LabRequest`.** A node that writes no `message.summary` gets
  the schema name back as the summary, and a note that only repeats the schema is not a note.

## No control that does nothing (SUP-1344)

The QA sweep of the built application (SUP-1314) found four places on the console and the receipts
screens where a person clicks and gets nothing. They are one rule, missed in four places: **a
deployment draws a control only for something it can do.** None of them is a data or contract
change; all four are what this design already says about absence, applied to actions.

| What was there | What is there now |
|---|---|
| Five `disabled` buttons — `Propose a change`, `Change history`, `Download the signed set`, `Download the bundle`, `Run verify again` — each carrying its reason in a native `title` | No button, and the reason as text on the frame (`ElsewhereNote`, under `How a change is made`, `Where the signed set is`, `Where verify runs`, `Where the bundle is`) |
| Four nav items with no `href`, rendered as `<span>` in the colour and size of the three that work | An item with nowhere to go is not drawn. The design's full nav is what a deployment serving all seven pages passes `hrefs` for (`EveryPage` story) |
| A sessions row that is not a link, so "open a session" is a flow that does not exist | The row opens its session: the link spans the row (`after:inset-0`), and `LiveConsole` can open the one session the node holds |

Why the reason had to leave the tooltip: a `title` does not exist on a touch device, in a
screenshot or in the video, and the control under it reads as an ordinary button in every frame
the pitch is cut from. The dashed card is the mark this product already uses for "nothing here,
and here is why" — the empty rail, the receipts view before a run, the boundary a node has not
served — and an action that happens somewhere else is exactly that.

Two props changed meaning rather than shape: `proposeNote` / `downloadNote` / `rerunNote` no
longer *disable* an action, they *replace* it. A screen given no note still draws the design's own
buttons, which is what the stories show.

## The operator console (SUP-1389)

Denis ruled on 2026-12-31 that the console stops recording proposals and becomes a real operator
product: a person signs in with their organization's identity provider, holds one of three roles,
and what they apply is signed by the node and written as a receipt. The architecture is
`docs/adr/ADR-010-operator-console.md`; this section is the design of the screens it implies, and
the artefact is the code under `src/components/operator`, the copy in `src/copy/operator.ts` and the
stories beside each component.

Everything here is **fixture-driven and beside the running application**. `src/app/*` is untouched:
the screens that are filmed today keep working, and nothing visible changes in a deployment until
Denis has agreed to the design and SUP-1391 wires it.

### The one sentence the whole surface rests on

> **Applied by *who* · signed by the node.**

ADR-010 §2.6 fixes it, and `src/copy/wording.spec.ts` fails the build if any string in
`src/copy/operator.ts` or `src/copy/product.ts` drifts back towards "signed by the officer". The
list it enforces is ADR-008's plus ADR-010's four additions, and the test walks the **values** of
the copy trees rather than the files, so the prose that explains each banned phrase can contain it.

The distinction the test is narrow about is worth stating, because it is the whole chain of custody:
the officer's own key *does* sign the organization pack and the policy set inside it, out of band,
and that set is generation 0. What may never be said is that an officer signed a set **this console
applied** — the node signed that one, inside the perimeter, on an authorized request, and the
receipt binds the two. So "the set the officer signed" is allowed and "signed by the officer" is
not.

### Sign-in, the header, and the three roles

| Screen | What it is |
|---|---|
| `SignInScreen` | What the console is for, the way in, and what stays public. The public half is not a courtesy: the proofs, the receipts and `verify` need no sign-in by design, and a login page that implied otherwise would be the product's first screen contradicting the product. |
| `SignedInAs` | The header strip: name, provider, role as a **word**. Three roles in three tints is a legend a reader has to learn; the word fits in the space the tint would have taken. |
| `WhoAmI` | The whole of `whoami` as a panel, including the subject hash and the sentence that says a published receipt carries that hash and no name. |
| `SessionBanner` | A session running out, or out. Keycloak's access tokens live five minutes and the dashboard refreshes silently while it can — what a person has to be told is the moment it stops, and that their draft is not lost. |
| `StepUpNote` | ADR-010 §6's ten-minute `auth_time` rule, as a panel where the apply would be, naming how long ago they actually authenticated. |

**Four sign-in failures, four screens**, because a person can act on each and it is a different
person each time: no role (an officer grants it in the provider), provider unreachable (nobody —
it is the node's own connection), token rejected (the deployment's issuer settings disagree with
the provider's), and **no provider at all**, which is not a failure but the pack flow ADR-010 §7.4
keeps. That last one is the only state whose action is a link, to the read-only console this
deployment correctly serves.

**The nav does not change with the role.** Every role may read every page, so a nav that hid pages
would hide readable things from somebody allowed to read them. What changes with the role is which
controls the page inside draws, and SUP-1344's rule is unchanged: a control a role may not use is
not rendered as a working button, and `RoleNote` stands where it would have been, naming the role
the reader actually has. What the nav still hides is a page this deployment does not serve.

### The boundary, from draft to signed

Nine stages in one component, because they are one screen — the officer never leaves the page the
sentence is on, and only the aside beside it changes:

`applied` → `draft` → `review` → `signing` → `signed`, with `invalid` (the schema check refused it),
`refused` (expired / stale / failed), `advanced` (the Cedar text edited directly through the same
compile), and `unrecognised` (ADR-010 Q19).

Four decisions in it are worth keeping:

1. **The confirmation is the page, not a dialog.** The thing being confirmed is the diff, and a
   modal that covers the diff asks the question with the answer hidden behind it — the officer ends
   up pressing the second button on the strength of having pressed the first. `review` is therefore
   the page itself: the sentence as it will read, the compiled set beside it, both hashes, what it
   closes for peers, whose authority the receipt carries, and one filled button under all of it.
2. **The diff is not green and red.** `docs/visual-language.md` spends green, amber and red on the
   three outcomes and nothing else, and this diff sits on a console where a peer's outcome is drawn
   in exactly those three. The marks are structural instead and survive grayscale and the camera: a
   `+` or `−` in its own gutter, a left rule, the added line at full weight on a raised surface, the
   removed line struck through in the faint tone. Each carries its state as screen-reader text.
3. **No hash where there is none.** The node compiles, *then* validates, *then* hashes (§2.2), so a
   set that failed the schema check has no meaning hash and `HashChange` draws nothing to the right
   of the arrow. A placeholder would be a number no peer will ever see.
4. **A set the sentence cannot describe is never rewritten** (Q19). A console that reshaped a
   hand-written rule into its own template would produce a sentence that is true of a set nobody
   signed — the one failure on this surface an auditor could not catch. There is no sentence, the
   Cedar is beside it in full, and the way to change it is the way it was written.

The **change history** is the other half of "applied, not proposed": one row per generation, read
from the `boundary.applied` receipts, as ADR-010 §2.6's line in table form — *when · who · what
moved · meaning hash old → new*. The hash column carries **both** halves, which is what makes the
chain readable down the column: this row's previous hash is the row below it, to generation 0,
which is the set in the pack. A rollback is a new generation whose meaning is an older one; nothing
is ever rewound.

### Peers, sessions, data sources, organization

- **Peers** — hostname, fetch, decision. Two of the four checks are answered by the fetch; the
  third is this organization's own decision and is what the button is for; the fourth happens
  between two enclaves at the handshake and cannot happen on a console. The last two stay `pending`
  — the existing rule is that a check which never ran is neutral and never red, and the rule this
  screen adds is that it is never green either. The checks are the Session Room's own component and
  its own four names. **This console cannot pin a cloud root** (ADR-010 item 6): a host whose
  evidence chains to an unpinned root is not approvable, the reason is on the frame, and the
  pinned-root document the command-line tool wrote is imported beside it rather than discovered
  from a refusal. (It carries no signature, and SUP-1419 corrected this copy where it said so.)
- **Sessions** — the template offers only what the applied sentence permits, with k inside the
  passport's own floor and ceiling, and states the bound on the label rather than enforcing it
  silently. The list is the read-only console's own `SessionsList`, unchanged; what this release
  changes is that there are many rows, which is a story and not a design.
- **Agent settings** — one page, two owners (§5.2): the endpoint is a trust decision and an
  officer's, the sampling is an operator's. The model credential is never its value, at any role, in
  any state — and since SUP-1405 not even *whether one is set*: `modelEndpointSettingsSchema`
  deliberately carries no field for it, because a settings document is signed and kept and a
  credential lives in the pack's unsigned `credentials` sibling. The approved frame drew a
  `Set` / `Not set` badge; the node serves nothing behind it, and a badge with nothing behind it on a
  screen about honesty is the one thing this surface may not do. The card says what is true instead.
- **Data sources** — the records server is a container of this Pod and is not a setting; what the
  card names is what that server says it is and which tools it advertises, because the node serves no
  URL for it and a console that printed one would be printing something it made up. What an operator
  binds is the dataset, and the list is an **operator's** read (the node answers it over MCP), so a
  viewer reads what is bound off the settings document and is told in one sentence whose the list is. Its attribute classes and its synthetic flag are attributes of the
  signed entity set, so they are read-only here with a link to the editor, and a dataset the set
  does not declare cannot be bound at all. The synthetic flag says its consequence in words: a
  dataset reported as real carries no marker, and the first session after that is a session about
  people.
- **Organization** — name, identity provider, the officers list (**informational**, and it says so:
  authority is the role claim, and granting the officer role happens in the provider's admin
  console), the approvals row that says four-eyes is off (Q20), the export schedule, the signing key
  with its retired predecessors, and **the recovery story as one paragraph on the screen**. That last
  one is on the page rather than in a runbook because it is the first question an operator asks about
  an application holding signed state, and an answer they have to go and find is an answer they will
  assume.

  Three things on it are *reported* and not decided here, and each says so in words rather than by
  being a disabled control: the officers (a role is a property of a request's token, so there is no
  role badge on a row and the list grants nothing), the approvals row (designed, deliberately not
  built — a console with no row at all would let a reader conclude that one officer is all this
  organization ever required), and what a key rotation does and does not invalidate (two lists,
  because the honest answer has a surprising half: nothing already signed is invalidated).

  The name and the export schedule share **one Apply**, because they share one signed section:
  `settings/<g>.json` is whole at every generation, and an Apply per field would be promising a
  generation per field (SUP-1405).

### Destructive actions are two steps, not red

Revoke, stop and rotate take something away, and every convention outside this product would paint
them red. They are not red here: colour on these screens means an outcome, and a red `Revoke` beside
a red `BLOCKED` would teach a reader that it means two things. What guards them is stronger than a
tint and works in grayscale — each is **two steps**, and the second is a sentence saying what the
first will do. `Action`'s `undo` tone is the shape the first step takes, named so a grep for
destructive actions finds them.

### The new receipt types

Span names are ADR-010's, not the shorter spellings SUP-1389's description used: one record covers
approving **and** revoking a peer, one covers every settings section including the data source, and
the key rotation is `key.rotated`. A sentence per *outcome* would have been three sentences for a
span whose attributes say which it was.

| This issue asked for | ADR-010's record | Sentence in `product.ts` |
|---|---|---|
| `boundary.applied` | `boundary.applied` | An officer applied a new boundary, and the node signed it |
| `peer.approved`, `peer.revoked` | `peers.applied` | An officer changed who may ask, and the node signed it |
| `settings.applied`, `source.bound` | `settings.applied` | A setting was changed, and the node signed it |
| `session.started`, `session.stopped` | the same, plus `session.closed` | …started with signed parameters / stopped by an operator / an agreement was closed |
| `organization.key.rotated` | `key.rotated` | The organization’s signing key was rotated |
| — | `console.initialised`, `state.restored`, `set.imported` | the three start-up and recovery records of §3 |

They get a group of their own in the Receipts view — **What this organization applied** — because
they are the only receipts on that screen a *person* is behind; every other row is something the
protocol did, and a reader looking for "who changed the rule" should not have to read "everything
else this node wrote". `policy.loaded` deliberately stays where it is: a node saying which set it
started with is not a person applying one.

### Hand-off — for SUP-1391 and the rest of stage 2

Every component below is driven by props only and holds no state. The endpoint column is the
ADR-010 appendix row the screen reads or writes.

| Component | File | Props | Endpoint |
|---|---|---|---|
| `SignInScreen` | `components/operator/SignInScreen.tsx` | `organizationName`, `provider`, `state`, `verifyHref?`, `consoleHref?` | `GET /internal/console/identity-provider` (public on loopback); `/auth/login`, `/auth/callback`, `/auth/logout` |
| `ConsoleShell`, `ConsoleMain`, `PageHead` | `components/operator/ConsoleShell.tsx` | `identity`, `organizationName`, `evidenceDigest?`, `active`, `hrefs` | `GET /internal/console/whoami` |
| `SignedInAs`, `WhoAmI`, `SessionBanner`, `StepUpNote`, `RoleBadge` | `components/operator/SignedInAs.tsx` | `identity` | `GET /internal/console/whoami` |
| `Action`, `ActionLink`, `RoleNote`, `Confirm` | `components/operator/Action.tsx` | `tone`, `size`; `note` + `role`; `title`/`note`/`confirm`/`cancel`/`busy` | — |
| `BoundaryPage` | `components/operator/BoundaryPage.tsx` | `identity`, `slots`, `draft?`, `preview?`, `source`, `appliedBy`, `appliedWhen?`, `issuer?`, `appliedHash`, `generation`, `anchored?`, `cedarText?`, `openSlot?`, `stage`, `refusal`, `receiptSpanId?`, `receiptHref?`, `historyHref?`; since SUP-1400 `editable?`, `summaries?`, `reason?`, `signInHref?` and one handler per control (`onEdit`, `onOpenSlot`, `onChoose`, `onSummary`, `onReason`, `onDiscard`, `onReview`, `onApply`, `onCancel`, `onBackToDraft`, `onReload`, `onAdvanced`) — all optional, because a handler that is absent is a frame rather than a control | `GET /internal/console/boundary`; `POST /internal/console/boundary/preview` (the draft, compiled and hashed, nothing signed); `POST /internal/console/boundary/apply` — all three through `LiveBoundary`, which holds the state this component does not |
| `LiveBoundary` | `components/operator/LiveBoundary.tsx` | `identity`, `initial: ConsoleBoundary`, `rollbackTo?`, `historyHref?` | the flow: the debounced preview on every edit of a slot or a reading, the apply, and the re-read a 409 or a lost answer calls for (SUP-1400) |
| `DraftSentence` | `components/operator/DraftSentence.tsx` | `slots: DraftSlot[]`, `openSlot?`, `onOpenSlot?`, `onChoose?` | — (the draft never leaves the browser until the node compiles it; a list slot's choice adds or drops a member, and the floor is a field) |
| `CedarPreview`, `HashChange`, `ValidationFailure` | `components/operator/CedarPreview.tsx` | `lines: CedarLine[]`; `now`, `next?`; `message?` | `POST /internal/console/boundary/preview` — the node compiles, validates and hashes the whole slot set and returns `lines`, `hashNow`, `hashNext?`, `validation` (ADR-010 appendix, #88); the browser marks the difference |
| `HistoryPage` | `components/operator/HistoryPage.tsx` | `identity`, `generations`, `receiptHrefs?`; since SUP-1400 `rollbackHrefs?`, `signInHref?` | `GET /internal/console/boundary` — `history[]`, which is the chain **with** the display name from the node's private store on it (§2.6). Not `GET /internal/console/ledger`: that serves the same records without the name, and a second read of one chain would be a second answer to one question |
| `PeersPage` | `components/operator/PeersPage.tsx` | `identity`, `approved`, `evidence?`, `revoking?`, `stage`, `hostname?`, `boundaryHref?` | `GET /internal/console/peers` (each approved peer carries `open: {agreements, sessions}`, which the revoke confirmation should state as what it closes — #88); `POST …/peers/inspect`; `POST …/peers/apply` |
| `SessionsPage` | `components/operator/SessionsPage.tsx` | `identity`, `sessions`, `template?`, `stage`, `running?`, `sessionHrefs?`, `roomHref?`, `boundaryHref?` | `GET /internal/console/sessions`; `POST …/sessions`; `POST …/sessions/<id>/stop` |
| `AgentSettingsPage` | `components/operator/AgentSettings.tsx` | `identity`, `settings`, `editableBy`, `editable?`, `endpointDraft?`, `samplingDraft?`, `endpointState?`, `samplingState?`, `signInHref?` and one handler per control — all optional, because a handler that is absent is a frame rather than a control | `GET /internal/console/settings`; `POST …/settings/apply` (`model.endpoint`, `model.sampling`) — both through `LiveAgentSettings`, which holds the state this component does not |
| `SourcesPage` | `components/operator/SourcesPage.tsx` | `identity`, `editableBy`, `bound`, `datasets`, `available?`, `listed?`, `selected?`, `state?`, `server?`, `boundaryHref?`, `signInHref?` and one handler per control | `GET /internal/console/settings` (what is **bound**, every role); `GET /internal/console/data-sources` (the list, an **operator's**); `POST …/settings/apply` (`data.source`) — through `LiveSources` |
| `LiveSources` | `components/operator/LiveSources.tsx` | `identity`, `initial: ConsoleSettings`, `initialSources: ConsoleDataSources \| null`, `server?`, `boundaryHref?`, `signInHref` | the flow: the bind, and the re-read of **both** documents a 409 or an apply calls for |
| `OrganizationPage` | `components/operator/OrganizationPage.tsx` | `identity`, `organization`, `editableBy`, `editable?`, `nameDraft?`, `scheduleDraft?`, `providerDraft?`, `organizationState?`, `providerState?`, `stage?`, `rotated?`, `rotateReason?`, `rotateRefusal?`, `exportHrefs?`, `exportState?`, `importState?`, `importFile?`, `signInHref?` and one handler per control | `GET /internal/console/settings`; `GET …/ledger` (the signing key and the ones it succeeded, re-read after a rotation and after an import); `POST …/settings/apply` (`organization`, `identity.provider`); `POST …/keys/rotate`; `GET …/export` as a download — **fetched** rather than navigated to since SUP-1447, so that a refusal of it has somewhere to come back to — and `POST …/import` (SUP-1429). The archive card is absent on `editable: false`: such a deployment applies nothing, the node answers both routes 404, and a control with nowhere to go is not drawn (SUP-1344) |
| `LiveAgentSettings`, `LiveOrganization` | `components/operator/*.tsx` | `identity`, `initial: ConsoleSettings`, `initialLedger?`, `signInHref` | the flow: a stage, a reason and a refusal **per section**, the compare-and-swap on the shared generation counter, and the re-read a 409, an apply or a lost answer calls for |
| `SettingsControl` | `components/operator/SettingsControl.tsx` | `identity`, `section`, `editableBy`, `editable?`, `changed`, `applyLabel`, `stage?`, `refusal?`, `reason?`, `generation?`, `receiptSpanId?`, `signInHref?`, handlers | the control under all eleven settings sections and every answer the node can give it: whose it is (from `editableBy`), the reason the node records, the apply, the step-up, and the answers — signing, applied with the receipt, 409 on the shared counter, 422 with the field, 403 `role` with the role it needs, and 403 `stale-auth` as an answer the node gave with the step-up as its next step rather than a re-read (`SectionRefusalPanel`, which the key rotation draws too) |

The logic, and it is tested rather than reviewed:

| Function | File | What it decides |
|---|---|---|
| `mayChange`, `roleForSection`, `stepUpForSection` | `lib/operator.ts` | **who may change a settings section — from the document and never from a table here.** `editableBy` is served with `GET /internal/console/settings` (SUP-1382), so `REQUIRED` has no row for a section and `operator.spec.ts` asserts that it has none: a convenience that drifts from the enforcement point draws a button the node answers 403 to. A section the document does not name gets no control at any role, and the sentence about whose it is names no role either, because there is none to name. |
| `agentSettingsOf`, `endpointBody`, `samplingBody`, `numberOrText` | `lib/settings-draft.ts` | the document projected onto the fields and back. A sampling field holds **text**; a number travels where the text is one and the text itself where it is not, and never `NaN` — which over JSON is `null`, and would have the node refuse a field nobody typed into. |
| `datasetsOf`, `organizationStateOf`, `keySuccessionOf` | `lib/settings-draft.ts` | the bound dataset off the document rather than off a memory of the last apply; the signing key and its predecessors off the **chain**, which is the only place they are served, each retired key dated by the `key.rotated` record that retired it — and the key at generation 0 given no date at all, because nobody rotated into it. |
| `may`, `requiredRole` | `lib/operator.ts` | ADR-010 §1.4's table as **one** ladder. The node is the only enforcement point; this is the convenience derived from `whoami`, and a convenience that drifts from the enforcement point draws a button the node answers 403 to. `operator.spec.ts` asserts the ladder, the officer/operator split on the agent settings, that a viewer may nothing whatever is added to the table, and that `requiredRole` names the floor. |
| `sessionStateOf`, `stepUpNeeded` | `lib/operator.ts` | five minutes to the warning, zero to expired; ten minutes of `auth_time` for an officer write, and **never** a step-up offered to somebody who may not do the thing at all. |
| `checksOfEvidence` | `lib/operator.ts` | which of the four checks a public fetch can answer: two, ever. |
| `draftOf`, `isChanged`, `movedOf` | `lib/boundary-draft.ts` | which slots moved, and the §2.6 line. A value set back to the applied one is not a change — an apply that changed nothing would still be a generation, a signature and a receipt. |
| `cedarDiffOf`, `diffCountOf` | `lib/boundary-draft.ts` | which lines of the compiled text differ from the applied one. A longest-common-subsequence diff, because a set that gained a policy shifts every line after it and a positional comparison would report the rest of the file as changed on the one screen where the diff is what is being applied. |
| `slotsAtOf`, `rollbackSlotsOf` | `lib/boundary-draft.ts` | the sentence an earlier generation was running, walked back through the moves the node recorded between each pair of them. `undefined` where the walk cannot be completed — a gap in the history, or a generation that *dropped* a slot, which is undone by putting back a rule the record does not name. `rollbackSlotsOf` is narrower again: a draft is the applied sentence with values laid over it, so it can say *this slot reads differently* and not *this slot is not in that set at all*, and a generation of a different shape gets no rollback control. A rollback offered from either would put a sentence on screen that no generation ever was (SUP-1400). |
| `generationsOf` | `lib/boundary-draft.ts` | the change history as the table renders it, including the fall back to the subject hash a receipt actually carries where this deployment's private store has no name for it. |
| `staleSummariesOf` | `lib/boundary-draft.ts` | which rules' `@summary` still names a value this draft moved — the only ones whose field is drawn. Matched on a word boundary, because `10` is inside `100`. |
| `toggledList`, `membersOf` | `lib/boundary-draft.ts` | a list slot's value with one member added or dropped, in the catalogue's own order — the compiler sorts the classes it writes, so a draft that kept the click order would show a diff the apply does not produce. |

**What this deliberately does not do**, and why:

- **It does not wire anything.** No node changes, no routes, no session middleware; `src/app/*` is
  untouched and the filmed screens are the filmed screens. SUP-1391 does the OIDC half.
  *(SUP-1400 wires it: `LiveBoundary` holds the flow and `BoundaryPage` still holds no state —
  see* What SUP-1400 mounted *below.)*
- **It does not compile Cedar or compute a hash in the browser.** Both are the node's (§2.2). The
  screen marks the difference between two texts the node served, which is presentation.
- **It does not redraw the Overview.** The standards table came in afterwards, from SUP-1377 — see
  *The three SUP-1377 added* below — and the endpoint behind it is SUP-1387's.
- **It does not design four-eyes approval.** ADR-010 Q20 defers it past stage 2.
- **No new tokens.** Every surface here is composed from the set `globals.css` already has; the
  contrast gate still reports 130 pairs passing, and there was no colour to add that would not have
  been a second meaning for one of the three outcomes.

### What the CTO's review changed (SUP-1389, round 2)

Eight items, and four of them were one fault in four places: **two states on one screen**. A screen
that says both "Applied" and "Draft — not signed" is a screen a reader has to decide between, and
on a console whose whole claim is that it shows what is in force, that decision is the product
failing.

| Was | Is | Why |
|---|---|---|
| The green `Applied · Generation 4` chip stayed in the header through draft, review, invalid, signing and refused | The chip **is** the stage (`Draft`, `Review`, `Applying`, `Not applied`), and only `applied`, `signed` and `unrecognised` keep the applied tone; the generation chip reads `Changing generation 4` while a draft is open | A reader editing a sentence was told, above it, that it was applied |
| `Nothing on this screen has left the browser. The node knows nothing about this draft` — beside the node's own compiled set, its line counts and its hash | `Not saved, not signed. The preview on the right comes from your node; nothing is recorded until you apply.`, and the unchanged draft gets a preview with no changes in it | The issue asks for a live preview, so the preview stays and the sentence tells the truth about it. Compiling is not recording |
| `Apply and sign`, `Revoke and sign`, `Rotate and sign`, `Stop and sign`, `Import and sign` | `Apply`, `Revoke`, `Rotate the key`, `Stop the session`, `Import` — each with `Your node signs and records it.` under it (`SigningNote`) | The officer applies; the node signs. The imperative said the one thing §2.6 forbids, in the place a person reads last before acting. `wording.spec.ts` now fails the build on `… and sign` and on `about to sign` |
| No standards chips | `StandardChip`, five placements: `Cedar` on the rule panel, `IETF RATS` on the four-check row, `OAuth 2.1 · OIDC` on the provider fact in who-am-I, `OpenTelemetry` on the history's receipt column, `MCP` on the records server | Denis asked for the CEO's eight to be visible "but reasonably": one canonical place (SUP-1387's Overview table) and a chip only where the standard acts |
| `APPROVED BY · M. Halvorsen` under `Draft — not signed` | The applied pair is drawn only where something is applied; while a draft is open the running hash is in the aside, under `Running now` | A card headed "approved by" under a draft reads as the draft's approval |
| `CHAINS TO A ROOT WE PINNED` with nothing under it | The root's name, its `kid` and when it was pinned | A label with no value is a hole, on the densest screen |
| Two grey bars that read as *two of four failed* | `Your decision` and `At handshake` under them, through a new optional `notes` prop on `FourChecks` | The paragraph below always explained it; a reader giving the card ten seconds does not reach the paragraph |
| Generations 1–3 showed `—` for their receipt, and the rollback sat in the receipt column | Every generation ≥ 1 shows its span id and `Open`; the rollback has a column of its own | The rows **are** receipts — a `—` said a generation had none, which would mean the table was reading something else |

The sub-labels went **into** `FourChecks` rather than under it, and that is not tidiness: the four
names are laid out by that component's own grid, which folds to two columns below 17rem. A second
row of labels drawn beside it is aligned by matching classnames by eye and stops folding with the
bars the moment either changes — which the first attempt here did. A row given no `notes` renders
exactly as it always has, so the Session Room is untouched.

Two things the frames showed once the chips were in, fixed in the same round: the Cedar panel's
heading was being truncated to `THE RULE BOTH EN…` to fit the chip and the count on one row (it
wraps now), and a draft that had moved nothing drew `b907e4c1 → b907e4c1`, which is change notation
over an absence of one (the arrow is drawn only when the two differ).

And one the CTO raised as non-blocking: the Organization page put the key, the exports and *what
survives a restart* below the fold at 1920. It is two columns above a container width of 88rem —
chosen so the column folds back to one at 1440 both inside the console's nav and in a story, which
are 256px apart — and the recovery paragraph is now the second card rather than the last.

#### Where the standards chips are not

`SPIFFE` on the passport and `A2A` on a crossed envelope belong on the Session Room and the passport
view, which ship today and are filmed; the Overview table is SUP-1387's. `StandardChip` carries all
eight names so that issue reuses the one definition rather than drawing a second. The chip asserts
nothing the node did: it names the protocol the element beside it is *implemented with*, which is
why it never sits on an outcome, a verdict or a receipt's seal.


## The three SUP-1377 added

SUP-1377 and SUP-1389 turned out to be one deliverable designed twice, in parallel, on two
branches. The CTO merged #87 and made it the design of record; these three were in SUP-1377's own
statement of work, were deferred there to "stage 2", and are drawn here on top of #87's components
rather than beside them.

### 1. Overview → "Standards in this node"

Denis asked (2026-12-31) that the standards this product is built on be visible, "but reasonably",
and the CTO fixed what reasonably means: one canonical place and a chip where each standard acts.
The chips landed in #87; this is the canonical place, and the two share one definition — the row
and the chip both read `operator.standards[id]`, so a standard cannot be in the table and missing
from the chips.

A row says what the standard does **here**, what this node is running of it, and where it acts:

| Column | Where it comes from |
|---|---|
| Standard | `operator.standards[id].label` — the same word the chip shows |
| What it does here | `operator.standards[id].what` — the same sentence the chip carries for a screen reader |
| In this node | the node: library version, identifier, hash (`GET /internal/console/facts`, ADR-010 §9) |
| Where it acts | a link **named after the screen**, because the standard's name is already the row's first column |

**`null` is drawn as `null`.** A deployment whose pack names no model has no guardrails, and that
row says "not in this deployment" and shows no version. A standards table that listed a library
this Pod does not contain would be marketing on an evidence screen, which is the one kind of screen
this product cannot afford to put one on. The `NoModel` story is that case, and it is the row that
makes the other seven worth reading.

SUP-1387 builds the endpoint against `StandardFact` and reuses this page.

**What ships, and what the frame above shows (SUP-1387, CTO 2026-12-31).** The page as served has
**no deployment figures** and **four of its eight rows draw a dash**, and both are consequences of
the same rule this table exists for — a screen that makes no claims cannot open with one:

- *Boundary in force* is a **generation**, and a node keeps generations only once the sealed state
  of ADR-010 §3 exists (SUP-1380, which adds the figure). A `0` there would claim a history this
  node has not kept. *Peers approved* comes with SUP-1381 and *Sessions recorded* with SUP-1382;
  until then the page opens on the table and the evidence digest stays on the nav's foot, where
  this console has always carried it.
- MCP, SPIFFE, OAuth 2.1 · OIDC and NeMo Guardrails have no screen in this console yet, so their
  rows draw no link rather than a control that does nothing (SUP-1344). That is why the lede's
  second sentence is *"Where this release already has the screen a standard acts on, the row links
  to it"* and no longer *"Each links to where that standard does its work"*: the first was true of
  the approved frame, whose fixture linked all eight, and false of the page a person opens.

Both frames are stories, side by side: `Standards` is the design above, `AsServed` is
`standardFactsOf` over the document the node serves. The four links are named after their screens —
Boundary, Peers (`/console#peers`, the fragment the peer table answers to), Sessions, Receipts.

### 2. The consequence, counted, first

Applying a boundary is not "a sentence changes": every agreement made under the set running now is
closed and every run under one stops (ADR-010 §4.2). On the frames that fact sat third, in grey,
and uncounted. It is now the first line of the review panel, in the reading colour, with the node's
own numbers:

> Applying closes 2 open agreements and stops 1 running session. Each gets a receipt saying why.

The counts are the node's — `wouldClose` on the preview, `open` on an approved peer (ADR-010
appendix, #88) — so they are knowable before anything is applied. The same sentence is the first
line of the revoke confirmation, with the peer's name in it.

**A count of none is a sentence too**: *nothing is open with any peer right now, so applying closes
nothing*. Two zeroes on a confirmation screen are a reader doing arithmetic at the moment they are
deciding something. `closesLine` is in `lib/operator.ts` with its own test, because the sentence
has three forms in two places and that is exactly the kind of thing that drifts apart in two
components.

### 3. Loading

A pane waiting for the node says **what it is waiting for** — *Reading the boundary this node is
running* — because a spinner on its own is a screen that could equally be broken, and the whole
claim of this product is that every value on it came from somewhere.

The bars do not fill. Nothing here knows how long the node will take, and a progress bar that is
not progress is a small lie told every time the screen is opened; they breathe at `--motion-breath`,
the rate the agent thinks at, and `prefers-reduced-motion` stops them dead. What they do carry is
the shape of what is coming, so the page does not jump when it arrives.

One new motion utility in `globals.css`, no new colour token: the contrast gate still reports 130
pairs passing.

## What SUP-1400 mounted (the boundary editor on the node)

SUP-1389 drew the screen and SUP-1380 built the endpoints; this is the wiring between them. The
division it keeps is the one the design was reviewed on: **`BoundaryPage` holds no state**. Every
control takes its handler as a prop, a handler that is absent is a frame rather than a control, and
the flow — compile the draft on the node, compare and swap on the base hash, re-read a boundary a
409 says has moved — lives in `components/operator/LiveBoundary.tsx`. That is why the stories still
mount every stage with no handlers at all, and why the design check is still a check on what a
reader sees.

| Screen | Route | What it reads and writes |
|---|---|---|
| `app/console/page.tsx` | `/console` | reads `whoami` and the boundary **on the server**, so the screen opens on the set that is running rather than on a skeleton. A deployment whose pack names no identity provider still renders the read-only console of ADR-009 here, unchanged — that is the recording stand, and it is the one page that must not redirect it to a sign-in it does not have |
| `app/console/history/page.tsx` | `/console/history` | the change history, read once on the server for the reason the Overview is: a history moves when somebody applies something, which is an act with a confirmation screen in front of it and not a thing that happens on a tick |

Four decisions worth naming, because each one is a thing the screen could have got wrong:

1. **Which slots are editable, and why only two.** The attribute classes are chosen from the
   catalogue the officer signed — the node holds the console's shape to the *anchor's*, so the
   catalogue is what generation 0's own sentence says, walked back through the history — and the
   smallest group is **typed**, because no document bounds it. A list of five round numbers there
   would be this screen inventing a constraint the boundary does not have, and an officer who needs
   12 would have to edit the files and re-sign to get it. The two output kinds carry their own id as
   their value and the two `forbid` slots carry a context attribute, so neither has anything to
   choose between and both are drawn as words.
2. **The readings, offered where the change made them stale.** `@summary` is inside the Cedar AST
   and travels under the same meaning hash as the rule it describes, so the node refuses to write
   one and refuses an apply that leaves one out. Raising the floor leaves two clinic rules saying
   *at least 10 people*, and those two get a field. A column of six text fields on every draft is
   six questions nobody asked.
3. **The reason is above the Apply, not below it.** The node records a `reason` with every change
   and publishes a hash of it, and refuses an apply without one — so a field under the control would
   be a control that refuses and a field nobody looked at.
4. **`Edit the Cedar directly` is not drawn.** The node's console surface takes a slot set and
   nothing else; there is no endpoint that takes Cedar text, so on a mounted screen there is no such
   control (SUP-1344). The `advanced` stage stays as a story, for whatever endpoint answers it.

Two things the screen says that it could not have said honestly any other way:

- **A rollback is an apply.** The control on the history is a link into the editor with that
  generation's sentence in the draft; the officer reviews the diff and the hash against the set
  running now and applies it under a new signature and a new receipt. Nothing is rolled back from
  the table, and generation 0 is offered whenever its sentence has the shape the one in force has —
  re-applying the sentence the pack carried is exactly what a rollback is for, and `rollbackSlotsOf`
  refuses it as soon as a later generation added a slot, because a draft cannot say *this slot is
  not in that set at all*. The control is drawn for the officer alone and the editor it leads to
  checks the role again, because a URL is not a role.
- **A receipt id and a change record are two things, no longer two lifetimes.** A receipt is signed
  by a key that exists only in the node process that wrote it, and the published ledger keeps it
  across restarts: the ledger's span store lives on the state claim and a start appends to it
  (SUP-1431). The signed record of the change is on the state volume too and is what `verify`
  replays. The console says both where the span id is — beside it on the applied screen, and as its
  own card on the history — because a reader who takes an id away has to know what it is good for;
  what it no longer says is that the id stops resolving at the next restart, which was true while
  the store was emptied at start and would now send an officer to the history for a receipt the
  ledger still serves (ADR-010 §5, amended on SUP-1380 and again on SUP-1431).

**One thing it took away.** The Overview's `IETF RATS` row pointed at `/console#peers`, the fragment
the read-only console's peer table answers to. A deployment with an identity provider now has the
boundary editor on that path and no peer table on it, so the row draws no link until SUP-1381's
peers screen exists — a label that sends a reader looking for something is the thing SUP-1387
removed. SUP-1419 gave it that screen and the link back.

## What SUP-1420 mounted (the Sessions screen on the node)

SUP-1389 drew the screen, SUP-1403 built the endpoints, and `0.2.1` shipped with the two not joined
up: the Sessions screen listed nothing and started nothing. This is the wiring, and it keeps the
division the design was reviewed on — **`SessionsPage` holds no state**. Every control takes its
handler as a prop, a handler that is absent is a frame, and the conversation with the node lives in
`components/operator/LiveSessions.tsx`.

| Screen | Route | What it reads and writes |
|---|---|---|
| `app/console/sessions/page.tsx` | `/console/sessions` | the list and the template read **on the server**, so the screen opens on the sessions that exist; `/api/console/sessions`, `…/sessions/template` and `…/sessions/<id>/stop` for everything after that |

The nav's `sessions` key pointed at `/sessions` — the read-only product's own list, which is a
different screen and always was. It points at `/console/sessions` now; a deployment with no identity
provider still lands on `/sessions`, unchanged.

Five decisions worth naming, because each is a thing the screen could have got wrong:

1. **The catalogue is the node's, and that is a new endpoint.** `GET
   /internal/console/sessions/template` serves the four things a start is checked against — the
   classes the signed entity set declares, the output kinds a permit policy of the set in force
   names, the peers the pack approves, the criterion ids the published vocabulary carries — plus the
   brief's own parameters, which is what the form opens on. A form built from a catalogue this
   surface assembled itself is a form that offers the value the node answers 422 to, which is the
   same fault `editableBy` exists to prevent on the settings screens. A template the node did not
   answer is a screen with the list on it and **no start**.
2. **The smallest group is stated, not asked.** The approved frame drew a number field for it inside
   the passport's floor and ceiling. `sessionParametersSchema` carries no `minSampleSize`, on
   purpose — it is the floor the boundary tests, and an operator who could lower it on the way into
   a session would be editing the boundary from the session screen. So the card says what the floor
   is, beside the passport bound that holds it, and offers no control: the same answer the agent
   settings gave the `Set` / `Not set` badge the node serves nothing behind.
3. **Criteria are chosen, not composed.** The rows are the brief's own criteria, in the brief's
   order. What an operator chooses is which of them this session asks and — where the vocabulary
   closes a criterion's domain — which members of each. How a criterion is compared is the study's:
   a `between 35 and 44` is shown as the brief states it and never rewritten into members, because
   that would change what is being compared. One member chosen sends `eq` and several send `in`,
   which is how the node's own matcher reads them; a draft that kept `in` for one member would be a
   criterion nothing can satisfy, refused by nobody.
4. **Running is a fact, not a stage.** It was a `stage` in the approved frame, and a stage is
   exactly what a reload loses. The card is drawn from the list — the newest session with no stop on
   it — so an operator who reopens the console, or who was never the person who pressed Start, sees
   the session that is running and can end it. The start stays on the head beside it, because a
   session whose act has finished is still open and the next question is a real one.
5. **What a stop closes is counted by the node.** `sessionSummarySchema` gained `open` — the
   agreements held under that session and the runs they are driving — so the confirmation reads
   *this closes 2 agreements and stops 1 run half-way* out of the very store the stop will empty. It
   also gained `stoppable`, which is `false` for exactly one row: the session everything unbound
   keeps filing into. The control is not drawn for it and the reason is on the screen, which is the
   node's own answer rather than this console's guess at which id that is — and the 409 stays as the
   second gate, drawn as a state (`SectionRefusal.kind: 'state'`) and never as *the screen moved*.

6. **A refusal lands on the screen it came from, and a re-run came from the page.**
   The two starts this screen has are not the same screen. One is the form, where
   the draft is still on screen, the operator is going to change one field and
   press again, and `starting` is that form's own busy state. The other is the
   re-run, which has **no draft at all** — it asks the parameters this screen
   already asked with. Sending its refusal to the form left the screen in a state
   it cannot draw: no form, because there is no draft behind one; no running card
   and no *Start a session*, because both are the page's; and the refusal panel's
   re-read does not move a stage. Only a browser reload recovered it, and the node
   produces that refusal for the most ordinary reason there is — pressing *Ask the
   same question again* while the first act is still in flight, which a node that
   runs one act at a time answers `already-running`. So the stage a start returns
   to is an argument, the re-run's busy state is its own control's, and both the
   declined re-run and the one in flight are stories (CTO review of PR #132).

**Two things it does not do**, and both are the node's answers rather than omissions:

- **A row does not open an arbitrary Session Room.** The room is the room of the session the node
  reports as in force — the newest one it has written a receipt in — so a start lands on the new
  `s-<ulid>` and the header carries that id. Every other row stays a row rather than a link to the
  wrong room (SUP-1344). A room per session id is a node change: `GET /internal/session` and its
  receipt stream are each **one** document about the session in force.
- **A re-run is offered for the question this screen asked, and no other.** The node publishes a
  session's parameters as a hash, not as a document, so a row this browser did not start has nothing
  to re-run from — and a reload loses the control, which the end-to-end suite asserts rather than
  leaves to a reader's surprise. The note on the card says so.

**One thing it took away.** The sessions table drew its own `h1` reading *Sessions* under a
`PageHead` reading *Sessions*: two first-level headings with one word between them, which a screen
reader announces as two screens. `SessionsList` takes `heading={false}` inside the console and stays
a named region by the same word; the read-only console is unchanged.


## What SUP-1419 mounted (the peers screen on the node)

SUP-1389 drew the screen and SUP-1381 built the endpoints; `0.2.1` shipped with neither joined, so
`/console/peers` was a 404 on every board and `CONSOLE_HREFS` had no key for it — found by QA on the
live stand while filming SUP-1385. This is the wiring, on the division the boundary editor keeps:
**`PeersPage` holds no state**, every control takes its handler as a prop, a handler that is absent
is a frame rather than a control, and the conversation lives in `components/operator/LivePeers.tsx`.

| Screen | Route | What it reads and writes |
|---|---|---|
| `app/console/peers/page.tsx` | `/console/peers` | reads `whoami` and `GET /internal/console/peers` **on the server**, so the screen opens on the trust that is in force rather than on a skeleton. Unlike `/console`, a deployment with no identity provider is sent to the sign-in: this path did not exist before this release, so there is nothing for such a deployment to keep |

Five decisions worth naming, because each is a thing the screen could have got wrong:

1. **The four checks are the node's verdicts, carried through.** The approved frame derived the
   strip from three booleans on the evidence card; a mounted screen cannot. `inspect` runs a real
   verification and reports *which* check stopped it with the stable `AttestationReason` behind it,
   and `chain` is red for an untrusted root, a chain that does not build, a cloud with no pinned
   root **and** a signer that is not bound to measured hardware. A console that recomputed the strip
   from the fields beside it would colour a different check than the node refused at — the role
   table's mistake (SUP-1405), on the screen where somebody decides whom to trust. The node's own
   sentence is rendered verbatim under the strip, because *which* is a bar and *why* is the next
   step.
2. **Adding and approving are one request.** A host the trust in force does not name gets two extra
   fields on its card, and the button sends `add` and `approve` together: one generation, one
   receipt, and a peer that is either askable or absent. An `add` on its own leaves a peer whose
   first handshake is the verifier's `pack.no-approved-digests` — an error about a misconfigured
   deployment rather than a decision about the peer (ADR-010 §4a item 4).
3. **A peer with no approved version is a row, not an absence.** The trust section keeps the entry
   and drops the digests, which is what makes the next handshake BLOCKED at the digest stage. A
   table that filtered those out would hide exactly the peer an officer came to re-approve, so the
   row stays and says what its next handshake meets.
4. **The answer panel is at page level, not inside the card it came from.** Applying clears the
   draft — the card's version is now a row of the table, the confirmation's approval is gone — so a
   panel nested in either unmounts at the one moment it has something to say. The first build of
   this screen applied a generation and showed nothing for it.
5. **The import says who verified the quote.** `policy pin-root` writes a plain document; there is
   no signature over it and the enclave cannot re-verify the quote, so the console reads four fields
   of the file to show the officer what they chose, sends every byte of it unchanged, and prints the
   sentence that the command-line tool verified it *and this enclave did not*. The earlier draft of
   this copy said the node verified a signature, which is a claim no part of this system can
   support; `wording.spec.ts` now fails the build on it.

**One thing it reuses rather than redraws.** A peers apply is refused the same five ways a settings
apply is — 409 on the one generation counter the whole organization shares, 422 with the validator's
sentence and its field, 403 that keeps `role` and `stale-auth` apart, and an answer that was lost —
so it draws `SectionRefusalPanel` and reads `operator.settings`'s words. Two renderings of one
refusal would be two readings of it, and the one that drifted would be the one nobody looked at.
