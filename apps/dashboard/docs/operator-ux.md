# Cohort Agent — the operator console (SUP-1377)

**Hi-fi.** The design of the console a person *signs in to and changes something with*:
sign-in and roles, the boundary from draft to signed, peers, sessions, data sources, organization
settings. It extends `docs/product-ux.md` (SUP-1309), which stays the design of record for the
Session Room, Receipts and Verify — those three screens are unchanged here and gain one thing
between them: who is signed in, and as what.

The artefact is the code in this directory: the copy in `src/copy/operator.ts`, the state in
`src/lib/operator.ts`, the components under `src/components/operator`, and the stories that show
every state at 1920×1080 and 1440×900, light and dark. This file says what was decided and why.

Not implemented: no route under `src/app` serves any of this, and no existing screen changed. The
frames are the design of record for the build, which is SUP-1379 to SUP-1382, and the standards
work of SUP-1387.

**The concept gate passed on 2026-12-31**: Denis reviewed the concept frames — "ну норм", the
console reads as applying rather than proposing and the signing moment is honest enough. The CEO
reviewed the same frames line by line, and the CTO reviewed the hi-fi pass; decisions 7 to 10 are
what came out of those three readings.

## What changed in the world

Denis reviewed the live stand on 2026-12-31: the console looks read-only and has nothing to
configure. It was read-only honestly — a boundary change was a newly signed policy set an officer
produced out of band, and a browser holds no key, so the console *recorded a proposal* and applied
nothing (`docs/product-surface-contract.md`, rule 2). His ruling is that this becomes a real
operator product, with login, immediately (SUP-1375).

ADR-010 is what makes it possible without giving up anything: the node generates an organization
signing key **inside the perimeter**, and signs a new set only on a request it has authenticated to
a named human role through the organization's identity provider, recording who, when, from which
issuer, and what moved. The officer's key out of band still anchors the chain.

So the console gains a write path, and the design's problem is the one that creates: **make it
impossible to mistake a draft for a rule.**

## Ten decisions

### 1. The draft, the review and the applied sentence never look alike

Three states of one sentence, and the screen separates them by heading, not by styling:

| State | What it is | How the screen says so |
|---|---|---|
| Applied | What the node is running and has signed | The sentence as text, `Applied` badge, "Applied by … · signed by the node" |
| Draft | What this person typed; nobody has seen it | A heading that reads *Draft — not signed, not recorded*, and the line "nothing on this screen has left the browser" |
| Review | What the node compiled out of the draft | *What you are about to sign*, with the diff, both hashes and one filled button |

A draft that merely looked a little different from an applied sentence would be an applied sentence
to anybody who had not seen both.

### 2. The confirmation is the page, not a dialog

The thing being confirmed is the diff. A modal that covers the diff to ask "are you sure?" asks the
question with the answer hidden behind it, and the officer presses the second button on the strength
of having pressed the first. `review` is therefore the page itself: the sentence as it will read,
the compiled set beside it, `meaning hash <old> → <new>`, the reason, who it will be recorded as —
and one filled button under all of it.

**One filled button per screen, and it is always the one that makes the node sign something**
(`Action tone="signing"`). A person who learns that on the boundary screen knows what the filled
button on the peers screen does before reading it.

### 3. The Cedar preview is the reason the sentence is safe to edit

Raising the smallest group from 10 to 25 — one word in the sentence — rewrites four lines across
two rules, because running the matching protocol is a decision of its own (SUP-1274). A console that
showed only the sentence would be asking an officer to sign a diff they were never shown.

The preview comes from the node, which compiles the draft and returns the text **and the hash it
would have**. The browser never produces Cedar and never computes a hash; that is the whole of why
the preview is honest — the same compiler that will sign is the one answering.

### 4. A role sees fewer controls, never disabled ones

SUP-1344's rule, applied to a product that now has controls worth hiding: an action this person
cannot perform is **not drawn as a button**, and the sentence that says whose it is stands where it
would have been (`ElsewhereNote`). A viewer's boundary page is the sentence plus "Changing the
boundary is the privacy officer's. You are signed in as a viewer."

The navigation does **not** change with the role — every role reads every page. What changes is the
controls, and the permission table lives in one place (`PERMISSIONS` in `src/lib/operator.ts`, with
its own test): a role that gained a permission in seven `if`s is a role that lost it in one of them.

### 5. Half the four checks cannot be answered before a handshake

Adding a peer is a public fetch of its well-known endpoint. It answers whether the proof is fresh
and whether the hardware is genuine. It cannot answer the other two:

- **Approved version** is this organization's own decision — the person is looking at the card in
  order to take it. It is not passed; it is why the screen is open.
- **Both rules agree** happens between two enclaves at a handshake, and no fetch decides it.

So the card draws four checks with two of them unanswered and names which two and why. The old rule
was that a check which never ran is never red; this screen adds the other half — **it is never green
either** (`checksOfEvidence`, with its own test).

### 6. Every screen says where a change does *not* happen

Three controls a reader might expect are deliberately absent, each with its sentence on the frame:

- **Roles** are granted in the identity provider. A console with a role dropdown would be claiming
  an authority the token it was handed does not give it.
- **The signing key** cannot be exported, viewed or uploaded — only rotated. What the page shows is
  its digest and when it came into use.
- **Which attribute classes a dataset declares, and whether its records are real**, are attributes
  of the dataset in the *signed set* (ADR-010 §5.3). Binding a dataset is the operator's; changing
  what that dataset is, is a boundary change and the officer's. The data-sources page therefore has
  no "switch to real records" button for anybody, and says where the switch is.

### 7. The chip in the page header is about the page, not about the deployment

It read `Applied`, in green, above a block that said *Draft — not signed, not recorded* (CTO
review, 2026-12-31). Two states on one screen and the green one was about something the reader
could not see from there. The chip now names what is on the page — `Draft`, `Review`, `Signing`,
`Applied` — and the deployment's own state stays in the nav under "This deployment", where it has
always been. Green is kept for the stages where what is on the page *is* what the node is running:
applied, signed, and refused, because a refusal means the old sentence is still in force.

### 8. The standards are a table and eight chips, and nothing else

Denis asked (2026-12-31) that the standards the product is built on be visible; the CTO fixed the
shape: **one canonical place and contextual chips, nothing more, never in a headline**.

- **Overview → "Standards in this node"**, one row per standard: what it does *here*, the live fact
  this node serves (`GET /internal/console/facts`, ADR-010 §9 — library version, identifier, hash),
  and a link to the screen where it acts, named after the screen rather than after the standard.
  A standard the deployment does not run — a laboratory has no model, so no guardrails — says
  "not in this deployment" and shows no version. A standards table that listed a library this Pod
  does not contain would be marketing on an evidence screen.
- **A chip where the standard acts**: `Cedar` on the rule both engines evaluate, `IETF RATS` on the
  four checks, `MCP` on the records endpoint, `A2A` on the peers a session speaks to,
  `OpenTelemetry` on the receipts column, `NeMo Guardrails` on the rails of the agent settings,
  `OAuth 2.1` on the person's own sign-in block, `SPIFFE` on the deployment card.

  The CTO asked for `SPIFFE` and `OAuth 2.1` together on the "Signed in as" block. They name two
  different subjects — SPIFFE is the *node's* workload identity and the token is the *person's* —
  so they sit on the two things they identify, a hand's width apart in the same chrome. Flagged on
  the PR rather than done silently.

The chip has no colour of its own: the outcome colours mean admitted, declined and blocked, and a
standards chip borrowing one would cost a reader three seconds deciding whether `Cedar` passed
something.

### 9. The officer applies; the node signs. One panel says so, six times

The concept frames said `Apply and sign`, `What you are about to sign`, `Review and sign` — and
ADR-010 §2.6 forbids exactly that reading: a button addressed to a person that says "and sign"
makes that person the signer. The officer **applies**. The node signs, inside the perimeter, on an
authorized request.

So every change in this console goes through one panel (`ApplyPanel`), in one order:

1. **What it does to what is open**, with the node's own counts: *Applying closes 2 open agreements
   and stops 1 running session. Each gets a receipt saying why. Peers pick up the new rule at their
   next handshake.* On the concept frames this was third and grey; the CEO moved it first, and a
   count of none is written as a sentence (`nothing is open with any peer right now`) rather than
   as a `0`.
2. **What exactly changes** — the diff, the evidence card, the field.
3. **Why**, in the officer's own words. The apply endpoint requires it; only its hash is published.
4. **Who it is recorded as**, in one line, with the receipt's anatomy under `Details`.
5. **One filled button**, `Apply`, with `Your node signs and records it` beside it.

Six screens use it: the boundary, a peer approval, a revocation, the sampling, the model endpoint,
the organization's name and its identity provider. A person who has applied one change recognises
the next one before reading it — and a revocation is no longer a button in a table row, which is
what it was and what it should not have been for the second most consequential act in the product.

### 10. A set the console did not write is shown, never re-shaped

The sentence is a rendering of five policy shapes. An officer can sign a set that says something
those shapes cannot — a weekday clause, a second dataset — and ADR-010 leaves open (Q19) whether
the console should edit it at all. It should not: a console that offered to "edit" such a set would
either rewrite it into something it understands or claim to have kept something it did not.

So the `custom` stage draws the Cedar as the content, says *this set was written by hand*, gives
nobody an edit control whatever their role, and names where a change to it happens instead: the
officer edits the files, signs them, and the deployment is rolled onto them — the way this set
arrived.

## Wording

`src/copy/operator.ts` is the third copy file, and it is separate on purpose while the concept is
under review: the whole of what is new is one file a reader can read end to end, and reverting it
reverts the concept without touching a filmed string. The eight locked terms are unchanged; four
words are added, and each names something that did not exist before — *sign in*, *role*, *version*,
*draft*.

The CEO's review (2026-12-31) rewrote six lines and this file took all of them, with one exception
the CTO ruled on: **"meaning hash" stays**. §2.6 fixes the change-history line as
`meaning hash <old12> → <new12>`, `verify` prints it, and a second word for one thing is worse than
a dull word for it.

ADR-010 §2.6 fixes what may be said about who did a thing, and this file obeys it:

- "Applied by M. Halvorsen · signed by the node, 27 Dec 2026" — never "the officer signed the
  boundary", because the node signed it on the officer's authorized request.
- "Authorized through Clinic ID" — never "hardware-verified identity".
- "Every peer re-checks this hash at its next handshake" — never "takes effect immediately".
- The published receipt carries the actor as a hash and no name; the name on screen comes from the
  organization's own private record. The reason an officer types is in that record too, and only
  its hash is in the receipt — because the receipt is public and a reason is not.

## The states that carry risk

Every one of these is a story, light and dark:

| Screen | States |
|---|---|
| Sign in | idle · signing · **step-up** ("confirm it is you", for an officer write older than ten minutes) · no role · provider unreachable · token rejected |
| Boundary | applied · draft with a choice open · review · review on a quiet node · signing · signed · refused (sign-in expired) · refused (**somebody else applied first**) · viewer · operator · **hand-written set** · loading |
| Change history | versions with both hashes · empty · viewer |
| Peers | idle · fetching · evidence · stale evidence · approving · **revoking** · revoking with nothing open · host did not answer · viewer |
| Sessions | start (bounded by the sentence) · running · finished and re-run · **changing the sampling** (operator) · **changing the model endpoint** (officer) · no model in this deployment · viewer |
| Data sources | bound · source unreachable · real records · nothing bound · viewer |
| Organization | settings · **renaming** · **changing the identity provider** · importing an export · import refused (another officer's archive) · imported · viewer |
| Overview | the eight standards · a deployment with no model · loading · viewer |

The two refusals of an apply are different screens because they are different next actions: a
sign-in that expired needs the same draft applied again, and a compare-and-swap refusal needs the
officer to *read the sentence that won* before deciding anything.

## Loading, and why the bars do not fill

A pane waiting for the node says **what it is waiting for** — "Reading the boundary this node is
running" — because a spinner alone is a screen that could equally be broken, and this product's
whole claim is that every value on it came from somewhere. The bars reserve the shape of what is
coming so the page does not jump, and they do not creep towards an end: nothing here knows how long
the node will take, and a progress bar that is not progress is a small lie told every time the
screen is opened. They breathe at `--motion-breath`, the rate the agent thinks at, and a reader who
asked for reduced motion gets none of it.

## Deliberately left out

- **Overview, Receipts and Agent passports** behind the console nav: no screen of this concept
  changes them, and drawing them would have made the review about the wrong thing.
- **Four eyes on an apply** (two officers): ADR-010 designs it as a setting and does not build it in
  stage 2, so no screen here implies it.
- **The hosted Keycloak login itself**: it is the identity provider's screen, not ours.

## Handoff

`src/lib/operator.ts` is the contract the Developer implements against: `Identity`, `PERMISSIONS`,
`DraftSlot`, `BoundaryPreview`, `BoundaryVersion`, `PeerEvidence`, `SessionParameters`,
`DataSource`, `OrganizationState`. Every component takes props and imports no fixture; the fixtures
in `src/fixtures/operator.ts` exist for the stories and the design check, and the import guard
(`src/test/no-fixtures.spec.ts`) keeps it that way.

Two things the hi-fi pass owes this concept, both noted rather than hidden:

1. **The slot editor stays a button and a list in the flow of the page** — decided, not deferred.
   A popover over the sentence hides the words it changes at the moment a person is deciding about
   them, it is the one element on a 1920 frame that can cover another one's text, and it would add
   a Radix dependency this repository does not carry. The list is reachable by keyboard as it
   stands (`aria-expanded`, `aria-controls`, buttons in a list).
2. **The inputs are `readOnly`** — a reason, a hostname, a dataset, a sampling line. They are the
   shape of the control, not its behaviour, and the behaviour arrives with the endpoints in
   SUP-1379/1380.
3. **The counts in an apply panel come from the node**, and the endpoint that serves them is being
   added by the CTO alongside `POST /internal/console/boundary/preview`. Until then the frames take
   them as a prop, and the quiet-node story is there to prove the sentence still reads when they are
   zero.
