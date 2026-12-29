# What the product surface reads from a node

The Session Room, the Organization Console and Receipts and Verify are driven by
five documents. Four of them are new in stage 7 and are served by SUP-1313; the
fifth is the session document the audit board has read since SUP-1249 and is
unchanged.

Every document is declared in `packages/schemas/src/product.ts` and parsed
against that declaration before anything is rendered — the dashboard trusts the
node to be running, not to be well-formed. A document that fails to parse, or a
route that answers anything but `200`, is read as *absent*: the screen renders the
absence rather than a placeholder, exactly as the session document already does
(`src/server/node-source.ts`).

| Route | Document | Fills |
|---|---|---|
| `GET /internal/session` | `nodeSessionSchema` | the Session Room's perimeters, channels, four checks, sealed exchange, answer — via `composeBoard` |
| `GET /internal/session/receipts` | `sessionReceiptsSchema` | the session rail, the receipts view, and each peer's last request |
| `GET /internal/session/verify` | `verifyRunSchema` | the verdict, the ten checks, the transcript in the camera form |
| `GET /internal/console/boundary` | `consoleBoundarySchema` | the boundary sentence and the Cedar beside it |
| `GET /internal/console/sessions` | `consoleSessionsSchema` | the sessions list |

All of them are on the node's localhost surface, behind the gate, like
`/internal/session`: the console and the rail are local to the organization's own
node and nothing new crosses an organization boundary.

## The rule all four new documents keep

> **The node serves receipts; the glossary serves sentences.** — CTO, 2026-12-29

So the wire carries span names verbatim, ISO 8601 times, durations in
milliseconds, and receipt attributes as the label and value the receipt itself
holds. It carries no sentence, no screen state and no formatted number. The
English is `src/copy/product.ts`, which is the one file the Videographer also
works from (SUP-1310), and none of it goes into the measured node image, where a
copy edit would change the image digest and re-pin the listing (SUP-1292).

Two exceptions, both somebody else's prose rather than a sentence composed for a
screen:

- the `@summary` annotations of the signed policy set — the privacy officer wrote
  them and the signature covers them;
- the lines of a `verify` transcript — the camera form is a decision the CLI
  already made (SUP-1287), and a screen that re-wrote them would be showing a
  transcript that is not the transcript.

## What the frontend does with each

**`sessionReceiptsSchema` → the rail.** `sessionEventsOf` (`src/lib/room.ts`)
folds consecutive receipts of one span name into `× n`, interpolates an attribute
only when every receipt in the group agrees on it, marks the last row `now` and
appends the acts still ahead. A span name with no template renders raw.

**`sessionReceiptsSchema` → the receipts view.** `receiptGroupsOf`
(`src/lib/product/compose.ts`) groups the same receipts by act — the four checks,
the agent inside the perimeter, the sealed exchange, what crossed — titles each
group from `product.receipts.groups`, and renders each receipt's detail line from
its own `peer`, `outcome`, `schema` and `direction`. The attributes are rendered
verbatim in the third column, and the frontend decides how to render each label.

**`sessionReceiptsSchema` → the peers table.** A peer's "last request" is the
schema of the last `egress.message` that named it. Nothing else in any document
says what a peer asked for.

**`verifyRunSchema` → the verdict.** `verifyChecksOf` pairs each step id with its
sentence in `product.receipts.checks`. A step id with no sentence is rendered by
its id, for the same reason an unknown span name is rendered raw.

**`consoleSessionsSchema` → the sessions list.** The duration is rendered from
`startedAt` and `endedAt`; an open session shows its start and no duration.

**`consoleBoundarySchema` → the console.** The slots are the sentence and
`cedarSource` is the text beside it. **There is no write path, and the console
does not draw one**: a boundary change is a newly signed policy set the privacy
officer produces and the node loads, so the sentence is rendered read-only
(`editable={false}`) and the console says who signed the active one. A console
that could edit the sentence would be claiming the authority the signature exists
to deny.

## The six slots of the boundary sentence

`BoundarySentence` is one sentence with six values in it, and the ids are part of the contract:

| `id` | the sentence reads | effect |
|---|---|---|
| `aggregate`, `range` | "Our records may answer … and … questions about …" | permit |
| `classes` | the attribute classes | permit |
| `minimum` | "for groups of at least … people" | permit |
| `raw`, `free-text` | "… and … never leave this perimeter" | forbid |

A node that serves a set of slots the sentence has no place for renders what it can; a node that
serves none of them falls back to the officer's own `@summary` rules under the meaning hash, which
`GET /internal/session` already carries. "No boundary loaded" is shown only when there is no
signed policy set at all.

## A peer's role is not in the pack

Worth knowing for anything that reads these documents: an organization pack names its peers'
hostnames, organizations, display names and cloud builds, and **not what they are**. A node learns
a peer's role only from that peer's own `/public/status`. The screens therefore place the parties
by the protocol — who asked this node, and who it asked — and use a role only as the line under a
name when one was published (SUP-1312).

## Until SUP-1313 lands

Each route is read independently and the absence of one does not take the others
down: a node that serves `/internal/session` and nothing else renders the Session
Room with an empty rail, the console without its sentence, and the receipts view
with its empty state. That is the same degradation the board already has for a
peer it cannot read, and it is what lets this frontend be reviewed, filmed and
deployed against a node that is one release behind it.
