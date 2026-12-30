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
| Agent concludes | The conclusion rises into place; the orb settles (`settled`, no breath). |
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
- **The agent's conclusion keeps its caveat in every state.** It is node session state, not a
  receipt attribute: receipts carry the hash of each model call and never its text, so `verify`
  does not check the sentence.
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
| `ReceiptsScreen`, `VerifyVerdict`, `CheckList` | `components/receipts/…` | verdict, `VerifyCheck[]`, `ReceiptGroup[]` |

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

## The foot of the receipt detail column (SUP-1348)

`Show in the session` and `Raw attributes` were the last two controls on the console and receipts
screens that broke the rule above — enabled buttons, no handler, no destination, and unlike the
five actions of SUP-1344 no reason either, because there is none to give: both name something the
product genuinely has. The answer is one of each kind.

**`Show in the session` goes somewhere.** A receipt is a record of a moment in a session, and the
session is on this product at `/`. The screen takes a `sessionHref` — one for the whole screen,
not one per receipt, because a receipts view is one session's bundle and that is exactly what the
anchor above it counts — and `LiveReceipts` passes the Session Room, the same `/` the sessions row
opens. A deployment that holds receipts for a session it has no room for passes nothing and the
link is not drawn, the way `sessionHrefs` and `transcriptHref` already work.

What it does **not** do is put the receipt's own act in the frame, and that is deliberate. The
room's act is `board.act`, read from the node: it is the act the session is in **now**. A URL that
told the room to draw a different one would be the room drawing a state the session has left, and
nothing in `docs/node-contract.md` serves a past act's board — a replay is a different product
from a live room. What the room does give a reader arriving from a receipt is the session rail,
which already names every receipt by span id, so the receipt is in the frame on arrival. Marking
that rail entry — "you came from this one" — is the obvious next move and was left out on purpose:
it adds a visible state to the screen that gets filmed, for a reader who got there from a link,
and that is its own design decision rather than a detail of this one.

**`Raw attributes` does not exist.** Three reasons, and any one of them is enough:

- The column it sits at the foot of **is** the raw attributes — "the only place on the whole
  product where a raw attribute is the content rather than a detail", which is what the screen
  says of itself. A button promising a reader what they are already reading is worse than a dead
  one.
- The file behind it is the bundle, and where the bundle is already has a sentence two columns to
  the left: *Where the bundle is* — "served by the node, one file per receipt, under the session
  it belongs to". An `ElsewhereNote` here would be that note said twice.
- There is no URL to give it. The node serves receipt files on `GET /internal/receipts/:sessionId/*path`,
  and the node's addresses stay on the server — the browser never holds one. Making this button
  work means a new dashboard route proxying the bundle, which is a contract change and a different
  issue.

So the column ends on *What this receipt is worth*, pinned to the foot of the column the way the
checks column ends on *Not checked, and the screen says so*, with the session link under it where
a deployment gives one. The `rawAttributes` string is deleted rather than kept for later: a label
with no screen behind it is how the first pair got drawn.
