# Cohort Agent dashboard — visual language

Design for SUP-1245. The artefact of record is the code in this directory: the tokens in
`src/app/globals.css`, the components under `src/components/`, and the stories that show every
state. This note says what the decisions were and why, so the next person can extend them instead
of guessing at them.

## The direction

Industrial and brutally minimal. The screen is an instrument panel, not a presentation: no
gradients, no glow, no illustration, no icon that does not stand for a specific claim. Every
coloured surface on this screen means an outcome, and nothing else is coloured, so a viewer who
learns the three colours in scene 1 reads scene 3 without narration.

The arrangement does the arguing. Three labs are side by side with the same four rows because
the point is that one mechanism produced three answers. The perimeter is a drawn frame with bars
that stop at it because the point is that traffic stops there. Neither is an illustration of the
claim: both are rendered from counts the node holds.

## Colour

Three layers (`globals.css`): primitives → semantic → Tailwind utilities. Components use the
utilities only. A component never names a primitive and never carries a literal; a new token is
defined for light **and** dark in the same commit.

The light theme is what gets filmed. Dark exists and is checked, because the dashboard is a
read-only operations view that outlives the recording.

### Which theme a node renders

One decision, taken in CSS and nowhere else (SUP-1343):

| The page says | Renders | Who says it |
|---|---|---|
| nothing | the reader's own `prefers-color-scheme` | a deployed node, read by people we never meet |
| `class="light"` on any element | light, whatever the system asks | Storybook's light frame; anything that has to be certain |
| `class="dark"` on any element | dark, whatever the system asks | Storybook's dark frame |

The recording pins light at the browser instead of on the page — `colorScheme: 'light'` in every
context under `e2e/` — so a videographer's own system setting can never reach a frame.

It is deliberately not a script. A class written before hydration has to survive React rewriting
`<html>`; a media query has nothing to survive, needs no inline script a CSP would have to allow,
and never shows the wrong palette for a frame first. The cost is that the dark declarations appear
twice — under `.dark` and under the media query — because CSS cannot apply one block under two
conditions, and `scripts/check-contrast.mjs` fails the design check if the two sets ever differ.

### The three outcomes

| Outcome | Token | Light | Dark | Meaning on screen |
|---|---|---|---|---|
| ADMITTED | `--admitted` | `oklch(0.512 0.142 152)` | `oklch(0.782 0.152 152)` | Attested, digest approved, both boundaries permit |
| DECLINED | `--declined` | `oklch(0.542 0.124 68)` | `oklch(0.822 0.138 82)` | Attested; no intersection **for this request** |
| BLOCKED | `--blocked` | `oklch(0.518 0.192 25)` | `oklch(0.722 0.168 25)` | Valid hardware, unapproved code; nothing evaluated |

Each has a `-surface` and a `-border` companion (same hue, light and dark values for both). Green,
amber and red are the audience's existing vocabulary — spending them on anything other than the
three outcomes would be spending the one piece of colour knowledge the viewer brings.

`ERROR` has no colour and no badge. It exists in the protocol; the screen never renders it as a
decision (architecture 2.5, ADR-008). An operator-facing error uses the neutral error panel in
`DemoBoardUnavailable` and says that the session stopped.

Colour is never the only signal. Each outcome badge carries a distinct glyph — filled tick, open
dash, filled cross — and `OutcomeBadge`'s `WithoutColour` story is the grayscale check. The same
rule holds for handshake steps (ring, dashed ring, tick, cross, dash) and for `verify` lines
(`✓`, `!`, `×`).

### The rest of the palette

- `--primary` (blue) — the pinned channel and the active step. The only non-semantic accent.
- `--synthetic` (violet) — the synthetic-data marker, deliberately outside the outcome hues so it
  is never mistaken for a verdict.
- `--perimeter` / `--perimeter-surface` — the dashed boundary and its fill.
- `--sealed` — bytes neither side can read (PSI). Neutral on purpose: encryption is not a verdict.
- `--terminal-*` — the `verify` terminal keeps one appearance in both themes, because a terminal
  that restyles itself per theme stops reading as a terminal.

### Contrast

`pnpm design-check` runs `scripts/check-contrast.mjs` first: it parses the token file, resolves
both themes and checks 65 text/background pairs per theme against WCAG 2.1 AA (4.5:1 for body,
3:1 for large text and UI edges). 130 pairs, all passing. A token change that breaks a pair fails
the check rather than reaching a reviewer.

## Typography

Geist and Geist Mono, self-hosted via `@fontsource-variable/*` — the same pair the Swarm Cloud and
marketplace front-ends use, so this application does not invent a second voice. Self-hosted rather
than fetched: a filmed screen must not wait on a font CDN, and the image has no outbound route to
one.

- **Sans** carries labels, titles and the one line of prose under a heading.
- **Mono** carries every machine-produced value without exception: digests, hashes, policy ids,
  counts, k, widths, span ids, token claims, hostnames. If a human did not write it, it is mono —
  that is the rule a viewer learns in the first five seconds and relies on afterwards.
- Ligatures are off in mono (`font-variant-ligatures: none`): a hash is read character by
  character.
- `tabular-nums` on everything numeric, so a ticking clock and a growing count do not jitter.

Scale: Tailwind's default steps plus one addition, `--text-eyebrow` (11px, uppercase, 0.08em
tracking) for the label above every value. Card hierarchy is always eyebrow → title → body →
identifiers.

## Spacing

Tailwind's 4px scale, no arbitrary values. `gap` everywhere, never margins between siblings.
Panels are `p-6` (comfortable) or `p-4` (compact, used inside the handshake row). Groups are
separated by a `border-t` plus `pt-4` rather than by extra space alone, because at camera distance
a rule reads faster than a gap.

## How identifiers are shortened

Rules live in `src/lib/identifiers.ts`; the `EveryKind` story is the table.

- **Deployment digest: 12 hex characters**, grouped 4-4-4 with a hair space: `7f3a 0b1c 2d3e`.
  Twelve because `digest12` in the SPIFFE ID is the same twelve characters (architecture 6), so
  the header, the node card and the passport show literally the same string and a viewer can match
  them by eye. The `sha256:` prefix is dropped.
- **8 characters** for TLS fingerprints, policy meaning hashes, exchange hashes, span ids, jti and
  PSI result hashes, grouped 4-4.
- **Hostnames are never shortened** — the hostname is the trust domain, and truncating it would
  truncate the identity. Long ones truncate visually with the full value in `title`.
- **A value that is not a digest is not shortened like one.** Only a digest has a head that
  identifies it, so only a digest is cut to its head and grouped in fours. Where the call site does
  not know what it has — a receipt attribute, served as a key and a string — `isDigest()` asks the
  value (SUP-1349). Where it does, it still has to be right: the **session id** is a name somebody
  chose (`s-<organization>`, or `COHORT_SESSION_ID`), and drawn as a span id `s-cohort` read
  `s-co hort` on the one cell that says which session is on screen (SUP-1350). A name is rendered
  whole, as plain monospace text — no `Identifier`, because there is nothing to shorten and nothing
  to put in a tooltip.
- **SPIFFE IDs** render as `trust-domain · role · digest12`. The instance segment is dropped: it
  changes every process start and adds nothing a viewer can check.
- **A shortened value always carries its full value** — `title` for the pointer, `aria-label` for
  the screen reader, a Radix tooltip on a real `button` so a keyboard reaches it. The screen
  abbreviates; it never withholds.
- **Counts that crossed a boundary are ranges**: `40–60`, en dash, never an exact number. Below
  `k` the card says `suppressed (below k=10)` rather than rounding to zero.

## Wording

All copy is in `src/copy/dashboard.ts`; no user-facing literal sits in JSX. Designed against the
longest string first — `longTextClinic` in the fixtures is a 55-character organization name, a
68-character hostname and a three-line Cedar rule, and it has its own story on every component
that renders them.

Three wording rules come straight from ADR-008 and are not cosmetic:

1. BLOCKED says **"0 bytes of payload"** with a line naming what did cross (hostnames, key id,
   policy hash, request hash). "0 bytes" alone would outrun what the receipts show.
2. DECLINED shows the engine's own answer — `Cedar: no matching permit` plus the policy ids from
   `cedar.diagnostics` — and never says the peer's policy is stricter in general.
3. The model endpoint is a **"verified confidential endpoint"**, and the perimeter view states
   "Model endpoint signer: not hardware-bound" because today it is not. The screen states the
   limit rather than omitting it.

No vendor or hardware name appears anywhere on screen. `Cedar`, `PSI` and `OpenTelemetry` appear
where they work, per the storyboard's "Format" note. The PSI protocol is named by protocol
(`ecdh-psi, cardinality only`), never by library.

## Motion

Entrances only, and only where sequence is the information: handshake steps and `verify` lines
reveal with a 60ms / 45ms stagger, 220ms, `transform` and `opacity` only. The pinned channel and
an in-flight PSI exchange animate a dashed stroke while traffic is genuinely on them and are
static otherwise — a line that always moves says nothing. `prefers-reduced-motion` collapses all
of it; the token file carries the media query.

## Responsiveness is container-based

Every panel responds to **its own width**, not the window's: `@container` on the panel,
`@sm:` / `@lg:` / `@5xl:` on what moves inside it. A dashboard is a set of panels that are placed
differently in different acts, and a panel that consults the viewport instead of its own box lays
itself out for a width it does not have — the node card in the 20rem side column would arrange
itself as if it had 1920px. It also makes the 390px check mean something: the probe really is a
390px container, not a desktop layout squeezed into one.

## What each act puts on screen

The board has six acts and `act` is a field of the session state, derived by the node. The
arrangement answers the question the act is asking, which is why it is not the same every time:

| Act | On screen | Why |
|---|---|---|
| `organizations` | Two node cards with their full boundary, the pinned channel between them | The question is who set the rules, so the rules are the content |
| `question` | Both cards reduced to evidence, the boundary shown only for the node whose perimeter is the subject, the perimeter view beside them — with the inbound criterion that is already inside it and the agent's own conclusion | One perimeter is the subject; both rule sets were read a moment ago, and the conclusion is the hinge into the next act |
| `labs` | Both cards at their evidence, the three peers side by side | The frame belongs to the handshake |
| `exchange` | The result arrangement without its last panel: passport and the run on the left, the perimeter on the right, with the agent's conclusion still on it | The rounds cross between the handshake and the answer, and this is the only act that can show a run as `running`; the conclusion is what asked for the run, so it stays until the answer spends it |
| `result` | No organization column. Two columns, each read top to bottom: passport and PSI on the left, the perimeter and the result on the right. The agent's conclusion is dropped here | The organizations have made their point; stacked, the answer falls past the bottom of a 1080 frame, and the answer is the scene |
| `proof` | The terminal, full frame | It is a terminal |

Side-column cards use the compact density. That is not a detail: two comfortable cards plus the
Clinic's three rules do not fit in 1080, and a frame that scrolls during a recording is a frame
that was designed for a different screen.

**Why the exchange earned an act of its own (SUP-1277).** Confined to `result`, the exchange panel
could only ever read `done`: the rounds cross before the answer exists, so `running` was a state the
panel renders and no session could reach. Under the three laboratory cards it does not fit — stacked
there it falls 155px past the bottom of the 1080 frame `SceneFrame` hides and the camera crops, and
beside them it is worse — so the act the run belongs to is its own, and it is the result scene one
panel short. It is also a laboratory's last act: a laboratory runs the protocol, asks nothing and is
sent no answer, so without it a laboratory's own board never drew a panel for the one thing it did.

## The boundary is drawn broken where a message crossed it

The perimeter is a dashed frame with the inside work in it, and a lane reserved outside. A message
that crossed is a row *wider than the frame*: it runs through the dashed border into that lane, and
its own background paints over the border, so the boundary is visibly interrupted at exactly the
point where something went through. An arrow gives the direction — out for egress, in for an
admitted inbound message.

Both directions are modelled, because a session's first typed message is inbound: Pharma's
`CohortCriteria` reaches the Clinic before the local agent runs (architecture 5.1). A perimeter
that only knew about egress would have claimed nothing had crossed while the criterion was sitting
inside it. "Nothing has crossed" is reserved for a session where nothing has crossed either way.

Below the `@3xl` container width there is no room for the lane, so the row stays inside the frame
and its label — "crossed the boundary, inbound / outbound" — carries the meaning instead. That is
also what a screen reader gets in both cases: the geometry is the second signal, never the only one.

## The recording frame

`SceneFrame` is a 1920×1080 review stage so a story is looked at the size it will be filmed. It is
a review wrapper, not a layout primitive: `DemoBoard` is fluid inside it and is also checked at
390px, because a frame that only works at one size is a picture, not an interface.

## Design check

`pnpm design-check` is what the PR claims passed:

1. `scripts/check-contrast.mjs` — 130 token pairs against WCAG AA, both themes, and the two dark
   blocks compared declaration by declaration.
2. Every story mounted in real Chromium through Playwright (`@storybook/addon-vitest`), with
   `a11y: { test: 'error' }` so a serious or critical axe violation fails the run.
3. `Narrow390` stories assert `scrollWidth <= clientWidth` on a 390px probe, which is the
   "nothing overflows" rule enforced by the run rather than by someone remembering to drag a
   window.
