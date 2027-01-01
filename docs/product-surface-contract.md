# The product surface contract — what a node serves its own console

Status: implemented (SUP-1313, stage 7 of SUP-1237). Author: Developer.
Date: 2026-12-29. Design of record: [`apps/dashboard/docs/product-ux.md`](../apps/dashboard/docs/product-ux.md)
(SUP-1309). Frontend: SUP-1312.

The application designed in SUP-1309 — the **Session Room**, the **Organization Console**, and
**Receipts and Verify** — needs four things from a node that the audit board of SUP-1249 did not:
the session as a stream of receipts, the sessions a node has taken part in, the boundary as a
sentence a person can edit, and the approved versions of its peers. This document is what the node
serves for each, where every value comes from, and the two rules that decide what is **not** in any
of it.

Everything here is on the node's loopback surface (`/internal/*`), reachable by the dashboard
container of the same Pod and by nothing on the network. The chart's Ingress routes the gate and
the dashboard and never this; `apps/node/src/__tests__/console-endpoints.e2e.spec.ts` asserts the
gate answers 404 for every path below.

## Rule 1 — the node serves receipts; the glossary serves sentences

Decided by the CTO on 2026-12-29, in the review of PR #53.

No document below carries a sentence, a label, a state name or a rendered duration. It carries span
names, typed attributes, Cedar values and numbers; `apps/dashboard/src/copy/product.ts` is where
each becomes English, and `sessionEventsOf` in `apps/dashboard/src/lib/room.ts` is what renders a
rail out of them.

Two reasons it is that way round:

- **The copy stays in one file** — the one the Videographer also works from (SUP-1310), so the line
  on screen and the voice-over are one sentence rather than two descriptions of one picture.
- **No English goes into the measured node image.** A copy edit inside `apps/node` changes the image
  digest, which re-measures the listing and re-pins it on every recording cloud (SUP-1292). A
  wording change must not cost that.

The one node-authored sentence in the product is the agent's own conclusion, which is session state
and already on `nodeSessionSchema`.

Three consequences a reader of the code will meet:

- `SessionReceipt.name` is the span name **verbatim**. A span name the frontend has no template for
  renders raw, so a node that starts writing a new span never needs a frontend release first.
- The two `forbid` slots of the boundary sentence carry the Cedar context attribute they are keyed
  on (`rawRecords`, `freeText`), not a noun. The console reads the noun for those two slot ids out
  of `product.ts`, the same way it reads every other word on that screen.
- `SessionSummary` on the wire carries the session's window as two instants, `startedAt` and an
  optional `endedAt`. The `startedAt` / `duration` of `SessionSummary` in `room.ts` are the
  *rendered* forms the frontend derives: elapsed-so-far is `observedAt - startedAt`, and a finished
  session's length is `endedAt - startedAt`.

## Rule 2 — a console write cannot change a signed document

> **Scope since 2026-12-31.** This rule describes a node whose pack names no identity provider,
> which is every deployment of listing `0.1.8`. For a node whose pack carries
> `trust.identityProvider`, [ADR-010](adr/ADR-010-operator-console.md) supersedes it: an
> authenticated officer's request makes the node sign and apply the new set with the organization
> signing key and record a `boundary.applied` receipt. The proposal endpoints below stay for the
> first kind of node.

The three things the Organization Console is about are two documents a privacy officer signs: the
Cedar **policy set** (the boundary) and the `trust` section of the **organization pack** (the peers
and the versions approved for them). A node verifies both before it serves anything, archives them
verbatim into every session bundle, and `verify` replays every Cedar decision against the set it
finds there.

So there is no runtime mutation of either, and there must never be: a node that could edit them
would be a node whose receipts prove nothing about the rule they were taken under. The console's
write path over a boundary or an approval therefore **records a proposal** — what was asked for,
against the meaning hash this deployment is running — serves it back, and applies it to nothing.
Applying it is a human act: the officer signs a new set and the deployment is rolled onto it, which
is what the design's "Propose a change" and "Download the signed set" are for.

A proposal lives as long as the process. That is deliberate: the durable record of a boundary is the
signed set, and a node that persisted its own pending changes would be keeping organizational state
outside anything an officer signed.

The one console write that changes something now is **starting a session**, and it changes nothing
about what may happen: it runs the opening act the node already runs at bootstrap, every step of
which is still decided by the signed pack, the boundary and the egress gateway.

## Rule 3 — the node is the only enforcement point

> **Added 2026-12-31 (SUP-1379), for a node whose pack carries `trust.identityProvider`.** A node
> whose pack names none behaves exactly as it did before: every path below answers on loopback
> without a token, which is what keeps the recording stand valid while the console is built.

Every path in this document now requires an access token the **node** verifies, `viewer` included
(ADR-010 §1.5): `Authorization: Bearer <access token>`, validated against the issuer the signed
pack names, with the role read from the claim that pack points at and from nowhere else. A request
with no token is a 401 naming which check failed; a token without the role a path needs is a 403
naming the role; a provider the node cannot reach is a 503, because that is the node's own
connection and not something a different token would fix.

**A role a request body names is ignored.** The `requestedBy` field the proposal endpoints have
carried since SUP-1313 is a note on a proposal and has never been an authority; it stays for the
record it writes and decides nothing.

The dashboard is the OIDC client and is not an enforcement point. It redirects the browser,
exchanges the code on the server, keeps the tokens in a server-side session behind an `HttpOnly`
cookie — no token reaches browser JavaScript — and forwards the access token here. What it renders
by role is derived from `GET /internal/console/whoami`, which ADR-010 §1.2 is careful to call a
convenience: the node refuses the request either way, and a screen that drew a control this answer
says is out of reach would be drawing a control the node answers 403 to.

The role each path needs is in the table below. The ladder is `officer` > `operator` > `viewer`,
and `packages/schemas/src/console.ts` declares it once, for the node's guard and the console's
rendering both.

## The endpoints

| Method and path | Role | Document | Where every value comes from |
|---|---|---|---|
| `GET /internal/console/identity-provider` | public on loopback | `identityProviderSchema` | the signed `trust.identityProvider`; 404 where the pack names none |
| `GET /internal/console/whoami` | viewer | `whoamiSchema` | the verified token and the signed pack |
| `GET /internal/session/receipts` | viewer | `sessionReceiptStreamSchema` | this node's own receipts |
| `GET /internal/session` | viewer | `nodeSessionSchema` | this node's own receipts and signed pack |
| `GET /internal/console/sessions` | viewer | `sessionListSchema` | the receipts of every session this node holds, plus the result that crossed |
| `GET /internal/console/sessions/template` | viewer | `consoleSessionTemplateSchema` | what a start may be built out of: the four catalogues a parameter is checked against |
| `POST /internal/console/sessions` | operator | `sessionStartSchema` | mints `s-<ulid>`, signs `sessions/<id>.json`, runs the act with the parameters |
| `POST /internal/console/sessions/:id/stop` | operator | `sessionStoppedSchema` | closes this node's agreements for that session |
| `GET /internal/console/boundary` | viewer | `consoleBoundarySchema` | the signed Cedar set |
| `POST /internal/console/boundary/proposals` | operator | `boundaryProposalSchema` | records a change; applies none |
| `GET /internal/console/peers` | viewer | `consolePeersSchema` | the trust generation in force, plus this session |
| `GET /internal/console/facts` | viewer | `nodeFactsSchema` | the installed packages, the pack, the receipts, the records server |
| `POST /internal/console/peers/proposals` | operator | `peerApprovalProposalSchema` | records a change; applies none |
| `POST /internal/console/peers/inspect` | officer | `peerInspectionSchema` | the four checks over a pinned channel; applies nothing |
| `POST /internal/console/peers/apply` | officer, fresh | `peersAppliedSchema` | signs a trust generation and puts it in force |
| `POST /internal/console/roots/import` | officer, fresh | `rootImportedSchema` | signs a trust generation carrying a root `policy pin-root` verified |
| `GET /internal/console/settings` | viewer | `consoleSettingsSchema` | the settings in force, with which role may change each section |
| `POST /internal/console/settings/apply` | operator on the route, the **section** decides | `settingsAppliedSchema` | signs `settings/<g>.json`, emits `settings.applied` |
| `GET /internal/console/data-sources` | operator | `consoleDataSourcesSchema` | `list_datasets` over MCP, joined to the signed entity set |
| `POST /internal/console/keys/rotate` | officer, fresh | `keyRotatedSchema` | retires the signing key, records the succession |
| `GET /internal/trust/applied` | this Pod's gate, on loopback | `appliedTrustSchema` | the trust generation in force, signed |

Every schema is in `packages/schemas/src/console.ts` and is parsed on the way out as well as on the
way in: a document this node cannot compose is a 500 here rather than a field the screen renders
wrong.

A console path that declares **neither** a role nor `@PublicOnLoopback` is refused closed rather
than served (`apps/node/src/auth/console-auth.guard.ts`). The guard is global for that reason: a
guard routes opt into would have left the next path somebody adds open until they remembered the
decorator.

### `GET /internal/session/receipts` — the session as a stream

One entry per receipt **this node wrote**, ordered by receipt end time and then by span id, with
`spanId`, `name`, `at`, and `peer` / `outcome` / `stage` / `schema` / `direction` where the span
carries them.

- **Why the span id is the second key.** Equal timestamps are the normal case, not the edge one: a
  handshake writes four peer checks and an outcome inside the same millisecond. A rail that
  reshuffled them between two polls would re-enter rows in the middle of a transition. The span id
  is unique per receipt and does not move, so one session has one order.
- **`peer` is the display name the officer-signed pack gives the hostname**, and is absent for a
  hostname the pack does not approve — this organization has no name for it, and a bare host on
  that surface would read as the content (Denis, 2026-12-29: identifiers are secondary).
- **`outcome` is on `handshake.outcome` and on nothing else.** The attestation spans of the same
  handshake carry an `outcome` of their own — `VERIFIED` is a verdict about a proof — and reading it
  here would put it in a column of three boundary decisions.
- **`stage` is on `handshake.outcome`, verbatim and in either spelling.** The node's own outcome
  carries the prefixed name (`attestation.digest`) and the peer verifier's refusal carries the bare
  one (`digest`); they are the same stage written by the two halves of one handshake, and the reader
  normalises them (`stepOfStage`). It is served because an outcome without it cannot be read: a
  retried refusal and a final one both say `BLOCKED`, and only the stage says that one could not read
  the peer's evidence while the other read it and found a version nobody approved (SUP-1363).
- **`schema` and `direction` are only on an `egress.message` the gateway allowed.** The same span is
  written for a refusal, which carries `message.hash: ''` by construction, and a schema on it would
  let the rail say the message left the perimeter. The receipt stays in the stream either way: a rail
  that dropped a refusal is a rail that cannot show one.
- **`direction` is only ever `out` today.** That is a fact about the receipts and not a
  simplification: `egress.message` is what the gateway writes when something leaves. An arriving
  message is bounded by the *sender's* gateway and reaches this node through its gate, which holds
  the inbound half; `in` is served the day a node writes that receipt.
- **It does not refuse before the first receipt**, unlike `GET /internal/session`. An empty stream is
  the honest answer to "what has happened so far", and the rail renders the acts still ahead from it.
  A node that has loaded its boundary has written `policy.loaded`, so in practice it is never empty.

Known nit for SUP-1312, not a node change: `sentenceOf` in `room.ts` folds an `egress.message` group
with no agreed `schema` into `timeline.messageMany` ("{count} messages crossed the boundary"), which
reads wrong for a single refused message. The wire is right; the template needs a case.

### `GET /internal/console/sessions` — the sessions list

One row per session this node holds a receipt store for, newest first (ADR-010 §5.1). A node
outlives a session: an operator starts one from the console, a responder opens one for the id a
caller announced in its hello, and `COHORT_SESSION_ID` stays as the id of the bootstrap act. Each
row is what **this** node knows about one session — its own handshakes, its own crossings — and a
row about a session another organization started says nothing about the other participants' halves.

- `end` is **what the session produced**: `range`, `suppressed` or `none`, copied from the
  `cohortSize.kind` of the `CohortResult` that crossed. Nothing is re-bounded; the gateway produced
  that framing once.
- `outcomes` counts the handshake decisions that got it there, in both directions. A session with
  three laboratories has three outcomes and one result, which is why the two are separate columns
  (CTO, 2026-12-29). `ERROR` is in no bucket: a configuration fault is not a privacy decision
  (ADR-003).
- `participants` is this organization plus every peer a handshake of this session reached, in pack
  order — not the peers the pack approves. A row naming an organization that was never asked would
  say it took part in a collaboration it knows nothing about.
- `endedAt` is the `at` of the `egress.message` receipt that carried the result out — read off the
  receipts like everything else, not timed. Absent on a session that has produced no result, and
  absent on the side that **received** one: a receipt is written when something leaves, so the
  sponsor's node times the arrival of nothing, and serving its own last receipt instead would be a
  window this node measured rather than observed. There is deliberately no `durationMs`: one
  computed from the node's clock kept growing after the session had produced its answer, so a
  finished row read a longer duration on every poll.
- `parametersHash` is the hash of the parameters the session was started with, present only on a
  session **this** node started from its console: the bootstrap act runs the signed brief, and a
  session learnt from a caller's hello carries parameters that caller signed, not this one.
- `stoppedAt` is when an operator stopped it. A stopped session keeps its store, its bundle and its
  row — it happened, and its receipts stay published — so "open" is the absence of a stop.
- `open` is what is open **under** this session right now — the agreements this node holds bound to
  it, and how many gate sessions they are driving — which is what a stop would close. Served beside
  the row for the reason `ConsolePeer.open` is: the confirmation an operator reads says *this closes
  two agreements and stops one run*, and the number has to come from the very store the stop will
  empty rather than from a screen's arithmetic. `gateSessions` and not `sessions`, beside an `id`
  that means the other thing entirely (SUP-1420).
- `stoppable` is whether a stop of this session is one the node would carry out. `false` for exactly
  one row — `COHORT_SESSION_ID`, which cannot end while everything unbound keeps filing into it —
  and served so the console draws the control where the enforcement point would admit the write,
  which is the same reason `editableBy` travels with the settings document. A stopped session stays
  `true`: it was stoppable, and `stoppedAt` is what says it was stopped.
- **There is no `verdict`.** A verdict is what `verify` concluded over a published bundle, and a node
  that reported its own session VERIFIED would be asserting the one thing the whole proof surface
  exists not to take on trust. The console fills that column from a `verify` run.

### `GET /internal/console/sessions/template` — what a start may be built out of

The four catalogues `POST /internal/console/sessions` checks a parameter against, read off the very
documents it checks them against (ADR-010 §5.1, SUP-1420): `attributeClasses` are what the signed
entity set declares, `outputKinds` are the kinds some permit policy of the set in force names for
anybody, `peers` are the ones the officer-signed pack approves, and `criteria` are the criterion ids
the published vocabulary carries, each with its closed domain where this build declares one.

Served rather than published as a contract for a console to copy, for the reason `editableBy` is
served with the settings: the node is the enforcement point, and a form assembled from a second
catalogue offers the value this one answers 422 to — the person filling it in learning their own
organization's rule by being refused by it.

`parameters` is the signed brief's own, which is what a start that names none runs with and therefore
what a form opens on; it is absent on a deployment that carries no brief, whose start answers
`accepted: false` with `no-study-brief`. Two fields beside them are **not** parameters and are served
because the screen *says* them rather than asks them: `minSampleSize`, the brief's floor, and
`passportScope`, the root passport this node may issue for a request of its own — the bound `k` sits
inside. An operator who could move either from a session screen would be editing the boundary from
it, so the form states the bound and offers no field.

A `viewer`'s read, not an `operator`'s: the screen it fills is a screen every role reads, and
nothing in it sits behind a control the way the data-source list does — every field is already in the
signed pack or the set in force, both of which a viewer reads elsewhere on this surface.

### `GET /internal/console/boundary` — the sentence and the Cedar beside it

`policy` is the same `nodePolicyViewSchema` the board reads, so the console and the board cannot
disagree about which set is loaded; `source` is the officer's own `.cedar` text, comments included,
read from the directory the node loaded, one entry per file in file-name order; `slots` is the
sentence.

The slots are read off **Cedar's own JSON form of each policy** — the form the meaning hash is taken
over (`boundarySlotsOf` in `packages/boundary/src/boundary-slots.ts`). Reading the text with a
regular expression would have been shorter and would have been a second parser: a comment, a line
break or a redundant parenthesis would move what the screen says without moving what the officer
signed. The AST moves exactly when the meaning hash does.

| Slot | Read from | Attributed to |
|---|---|---|
| `aggregate`, `range` | `context.outputKind == "<kind>"` in a `permit` | that policy's `@id` |
| `classes` | the `Cohort::AttributeClass` entities of the signed set | the `permit` requiring `resource.attributeClasses.containsAll(context.attributeClasses)` |
| `minimum` | the **lowest** `context.minSampleSize >= n` of any `permit` | the policy carrying it |
| `raw`, `free-text` | a `forbid` whose condition *is* `context.rawRecords` / `context.freeText` | that policy's `@id` |

What it deliberately does not do is interpret. A set whose shape it has no slot for yields fewer
slots and the console renders the sentence with the parts it has — which is exactly why the Cedar
text sits beside the sentence on that screen. Three shapes it is explicitly careful about: a floor a
`forbid` sets is no floor at all (`within-passport-floor` is a ceiling on the delegation, not a
permission); a `context.rawRecords` that is an operand of a comparison is a value being compared and
forbids nothing; and neither of Cedar's two negations is read — an `unless { … }` condition is
skipped and a `!` node is not descended into, because a fact read out of either says the opposite of
what the policy means. No committed set uses `!`; the officer writes these files.

The document gains four fields on a node that holds applied state (ADR-010 §3): `generation` — 0 is
the pack's officer-signed set and every number after it is a set the node compiled and signed on an
officer's authorized request — `signerKid`, the key that signed the set in force, `history`, one
entry per generation newest first, and `appliedBy`, the display name out of the node's own private
store. `editable` is the answer to ADR-010 Q19: `false` for a boundary written outside the shapes the
sentence has slots for, and the screen then shows it read-only with "edit the files and re-sign"
rather than offering an edit that would silently rewrite a rule nobody asked it to touch.

`appliedBy` is the one field here that is not in a published document. A `boundary.applied` receipt
carries `actor.subject_hash` and no name at all, and the name beside it on the history screen comes
from the sealed private store so that a reader can see which of the two the published record holds.

### `POST /internal/console/boundary/preview` — what would be applied

200, and nothing is written. The same compiler, the same cedar-wasm validation and the same meaning
hash `apply` uses — `boundaryOf` in `packages/boundary/src/boundary-compile.ts`, the inverse of the
`boundarySlotsOf` the read above is built on — so the review screen shows the Cedar that would be
signed and the hash the officer is about to apply, rather than a rendering of it. 409 on a stale
base, as for `apply`: a diff drawn against a boundary that has since moved is a diff of the wrong
thing.

`wouldClose` is counted by the very store that will do the closing, so the confirmation says what
applying it costs before it is applied.

### `POST /internal/console/boundary/apply` — the officer's authorized change

200, and by the time it answers the boundary **is** the new one: the generation is on the state
volume, the receipt is in the published ledger and the engine evaluates the new set. A 202 here would
be the one place in this product where a screen said "asked for" about something already in force.

The body is the **whole** slot set and not a delta — `boundaryOf` writes a set and cannot take one
slot — plus the `@summary` of each policy, because the summary is the officer's own reading of the
rule and sits inside the hashed AST: nothing here authors or rewrites one, and a policy whose summary
is missing is a 422. There is no `requestedBy`: the actor is the token's subject, and a role a body
names is ignored (rule 3).

In order, and atomically: compile against the shape of the set the officer signed, validate with
cedar-wasm in strict mode through the loader the node refuses to start without, compare and swap on
`baseGeneration` — the generation the screen was drawn from, which a 409 answers with the generation
in force and the hash beside it; the generation and not the meaning hash, because a classes-only
apply leaves that hash exactly where it was (ADR-010 §6a) — sign the manifest with the organization
signing key,
write the generation to the sealed state, emit `boundary.applied`, close the agreements admitted
under the old hash, and swap the engine. A failure anywhere before the swap leaves the previous set in
force and nothing half-written, and the receipt is written only for a set that is in force.

### `GET /internal/console/settings` and `POST /internal/console/settings/apply`

The document in force — the organization's display name and officers list, the model endpoint, the
sampling numbers, the bound dataset, the identity provider, the approvals — plus `generation`,
`editable` and `editableBy`. Generation 0 **is the pack**: every value there is read out of the
signed `trust` section, and nothing is sealed for it. Every later generation is a document the node
signed on an authorized request, on the same generation counter the boundary and the peers move.

`editableBy` is served rather than written into the UI, for the reason the standards facts are: the
node is the enforcement point, and a screen deciding from its own table which control to draw is a
screen that can disagree with the 403. Two sections are an operator's — `model.sampling` and
`data.source` — and three are an officer's.

The apply route is **`operator`, and the section decides the rest**. Which role a change needs depends
on the body, which a route decorator cannot see, so the guard admits the lower of the two and
`SettingsApplyService` refuses the rest with the role it needs — in the same 403 shape the guard
produces, including the officer step-up, so a caller cannot tell which half of the node refused.

`baseGeneration` is the compare-and-swap and 409 carries `currentGeneration`. 422 names the field: a
dataset the signed entity set declares no `Cohort::Dataset` for cannot be bound, and an endpoint on a
cloud this organization pins no root for cannot be reached. Both are refusals of something an officer
has not approved, not of something this node does not support.

`approvals.fourEyes` is served and not settable (ADR-010 Q20). A console with no approvals row would
leave a reader to conclude that one officer is all this organization ever required.

### `GET /internal/console/data-sources`

What `list_datasets` answered over MCP, joined to what the entity set **in force** declares, with
`declaredInBoundary` served per row rather than used as a filter: an operator who cannot find the
dataset they were told to bind is owed "this exists and your boundary does not declare it" and not an
empty list. `available: false` on a deployment with no records server — Pharma and the laboratories —
which is a configuration state and not a fault.

### `POST /internal/console/keys/rotate`

A new signing key, the old one retired into `identity.json` as `keys.retiredSigning[]`, and a
generation of its own carrying the succession. Nothing is re-signed: `verify` resolves a signer by
`kid` across current and retired keys, so a bundle written under the old key stays checkable.

The record carries **two** signatures — the new key proves possession, the retiring key proves that
whoever held it authorized being succeeded — which is why its receipt span id is in the record before
either signature is made: the retiring key's private half is dropped the moment it is retired, so the
record cannot be re-signed afterwards the way a boundary generation's is.

### `GET /internal/console/export` and `POST /internal/console/import`

The archive of everything this organization has applied, and the way it comes back. Both officer,
because the archive is every document this deployment holds in one file.

The export carries both chains whole — every generation's signed policy set, every trust section with
its signature — plus the public halves of the signing keys those signatures resolve against, the two
published provenance documents and the ledger bundle as it is served. `?includePrivate=true` adds the
private store: the access tokens that authorized each change, and the display names behind the
subject hashes. That is a file of bearer credentials, so it needs an authentication inside ten minutes
— the same step-up an officer write needs — while the published half does not. No private key
material is in either: a retired key verifies what it signed and signs nothing ever again, so the
public half is all an import needs and the schema refuses a JWK carrying a `d`.

**One JSON document and not a zip.** Everything in it is already JSON whose signatures are checked
over canonical text, and an import has to parse officer-supplied bytes inside the enclave, where
`JSON.parse` behind a Zod schema is a narrower surface than an archive extractor. The node's JSON body
limit is 16 MB for this one route's sake; Express's own 100 kB is smaller than a four-generation
archive.

**The ceiling is the ingress's as much as the node's.** An archive grows with every generation this
organization has applied — about 150 kB each on Laboratory A — so the deployment whose archive is
worth restoring is the one that tests the bound. The nginx ingress controller's own
`client_max_body_size` is 1 MB and its `proxy_read_timeout` is 60 s, both below what this route needs,
and a refusal there happens in front of the node: nginx answers an HTML page, the node never hears the
request, and nothing the node would have said reaches the screen. So the chart sets the body ceiling
to the node's own 16 MB and the timeouts above the node's import ceiling, and the console names any
refusal that did not arrive as the node's JSON — *This was refused for its size*, or the status code
of whatever hop answered — rather than drawing the panel that says the write may have landed
(SUP-1446).

The import is anchored on **the officer, not on a signing-key id**: generation 0 of the archive has to
verify against the officer key of the pack this node runs with. Then every key is held to its own
thumbprint, every record's signature checked, every link of both chains walked, and every generation's
set loaded through the same loader a start uses and held to the meaning hash its record names — all
before anything is in force. The archive's signing keys are then adopted as **retired** keys of this
node and `identity.json` republished, and the newest generation of each chain is applied as a new
generation here with a `set.imported` record naming the source deployment and its last generation. The
boundary set crosses verbatim, signed by the source's key; the trust section is re-signed by the key in
force, because it is a value this node applies rather than a document an officer signed.

An archive whose generation 0 another officer signed is a 422 with `field: officer`, and the reason
says why: changing officers is a re-signed pack, which wins by archiving the chain and re-anchoring,
and that is a different act from an import.

Why any of it matters more than it reads: the state claim survives a Pod restart and does **not**
survive a listing version move or a boot of the confidential VM, whose state disk the platform wipes.
The export is the only way the applied boundary, the peers and the history come back after either.

### `GET /internal/console/ledger` and `/.well-known/cohort-agent/ledger/`

Every applied change, with the signature of the organization signing key over it. The first is the
console's read, behind the login like every other screen; the second is the same chain published
unauthenticated, because "every change to this boundary is a receipt" is a claim a peer has to be able
to check. Both carry hashes, opaque subject hashes, roles and timestamps, and nothing a person is
identified by.

It is filed **beside** the session stores rather than under the receipts root, and that placement is
load-bearing: the receipts index at `/.well-known/cohort-agent/receipts/` keeps listing sessions only,
because `discoverSession` in `apps/verify` takes its first entry and a ledger in that list would make
`verify --from <host>` resolve to the ledger instead of to the newest session.

### `POST /internal/console/boundary/proposals`

202, because nothing was applied. The answer carries `applied: false`, the `basePolicyHash` the
change was composed against, and the officer whose signature would turn it into a boundary.

What it checks is what the signed set makes checkable: an output kind has to be one the published
vocabulary names, and an attribute class has to be one this organization's own signed entity set
declares — the rule is `containsAll`, so a class with no entity behind it is one no officer could
sign. Narrowing the list is a change like any other and is recorded. The floor is not range-checked
beyond being a positive whole number: what is too low is a judgement the officer makes, and a node
that refused a number on its own behalf would be making it for them.

### `GET /internal/console/peers` and `POST /internal/console/peers/proposals`

"Who may ask, and under which version" — both halves the pack's. `approvedDigests` is what the
officer approved for that peer on the build that collects its evidence; `observedDigest` and
`outcome` are this node's own observations and are absent until it has one; `lastRequest` is the
proposal of this peer's last admitted request as **this node recorded it**, never a value read off a
message.

All three are read from the session projection and last as long as the session. `lastRequest` used
to be read from the live agreement store (`AdmittedExchangeStore`) instead, which expires an entry
with the gate's session lifetime — so the column was populated for fifteen minutes after an exchange
and empty for the rest of the deployment's life, which is when a console is actually read
(SUP-1347). An agreement a message may still be bound to and a record of what this node admitted are
two facts with two lifetimes, and the console reads the second.

A proposal is only ever about a peer the pack already names. Adding an organization is not a digest
approval — it needs a hostname, a cloud and a pinned root for that cloud, each established out of
band — so a console that let a reader name a new one here would produce a proposal nobody could sign.

Since ADR-010 §4.4 the page is drawn from the **trust generation in force** rather than from the
section the pack was mounted with: `generation` is what an apply compares against, `editable` says
whether an officer of this organization can apply one at all, `source` says whether a peer came in
on the pack or on a generation of this console's own, and `open` is what a revoke of that peer would
close — the agreements, and how many runs they are being driven from — counted by the very store the
revoke will empty, so the confirmation screen and the apply cannot disagree.

### `POST /internal/console/peers/inspect` — what a host is running

Officer, and no step-up: an inspection authorizes nothing, and a step-up in front of a question would
be a step-up in front of reading. Officer rather than operator because it opens a pinned channel to a
host the body names and fetches two documents over it.

The four checks are the Session Room's four and in its order. `evidence` and `chain` are about the
host by itself; `digest` is this organization's own decision and is answered here rather than left
`pending`, because the whole point is to see a version before approving it; `boundary` is always
`pending` — a Cedar decision happens between two enclaves at a handshake and cannot be taken by
fetching anything. A check that never ran is neutral, never red, and never green either.

It is the one path whose digest verdict is **reported rather than enforced**, which is why it is a
method of its own rather than a flag on the handshake's verification: the ordinary check stops at the
digest stage and never fetches `identity.json`, and that is exactly the state a host running an
unapproved version is in. Nothing it leaves behind lets a later handshake skip the digest check.

### `POST /internal/console/peers/apply` — the officer's authorized change to who may ask

200, and by the time it answers the trust section **is** the new one: the generation is on the state
volume, the receipt is in the published ledger, the verifier checks against it, and whatever the
revoke closed is closed.

The body is a **delta** — `add`, `approve`, `revoke` — which is the opposite of the boundary's apply
and is the right shape here: a trust section is a set of independent approvals rather than one
sentence a compiler writes, so "approve this version for this peer" is a complete description of what
the officer did, while "the whole list, with this one added" would also re-assert every approval they
did not look at. `baseGeneration` is the compare-and-swap (409 with the generation in force), and an
apply that names none of the three is a 400.

What it cannot do: pin a root. A root is in a pack because a human verified the TEE quote embedded in
it against a live control plane, so adding a peer on a cloud this organization pins no root for is a
422 naming the field, and the answer is to import a root first.

A revoke leaves the peer's entry in the list with no approved version against it, and the section
records that it was revoked. The next handshake therefore reaches the digest stage and is BLOCKED
there with the version the peer is running in its span — no new outcome and no new stage. It also
closes every agreement with that peer and names the gate sessions in the document below.

### `POST /internal/console/roots/import` — a cloud root an officer pinned out of band

The one step of approving a peer that no console can take, and the route exists to say so. Pinning a
root verifies the TEE quote embedded in the root certificate against a live control plane, and the
verifier that does it is BUSL-1.1 code confined to `apps/verify` — so it stays `cohort-agent policy
pin-root`, run on an operator's machine by somebody who is answerable for it, and what crosses here
is the file that run wrote, verbatim (`pinnedRootSchema`), with the generation the screen was drawn
against and the officer's reason around it.

The node checks three things, all of them about the **document** rather than about the cloud: its
shape; that the `fingerprint` recorded in it is the fingerprint of the certificate beside it; and
that the pin-time verdict says `verified` on a `trusted` network — the same two assertions
`TrustStore.load` holds a pack's own roots to. Each refusal is a 422 naming the field.

It cannot re-verify the quote, and nothing on this surface pretends otherwise: the `root.imported`
receipt carries `quote.verified_by: cli`, the record names the root by cloud, subject and fingerprint
rather than repeating it, and the console's own copy is held to that by `wording.spec.ts`.

An import widens and never narrows: the root is appended to the section's roots, because a cloud has
more than one root across a control-plane rotation and every verification already done was against
the roots that are there. A root this organization already pins is a 422 rather than a signed
generation for nothing.

### `GET /internal/trust/applied` — what the gate reads instead of the mounted pack

The one document that crosses the loopback seam in this direction, and it is **pulled**: on every
hello and every `/a2a` request, cached for a second and revalidated by `generation`. The gate binds
`0.0.0.0` as the Ingress target, so any route on it is public, and an endpoint there that took
"replace your trust" or "close these sessions" would be a public primitive for dropping another
peer's sessions.

It carries no token, like `/internal/identity` beside it: it is the Pod's own surface rather than a
person's, the gate holds no human token, and what keeps it off the network is the gate's 404 — which
`console-endpoints.e2e.spec.ts` asserts. 404 on a deployment whose pack names no identity provider,
and the gate then keeps serving from the mounted pack, which is generation 0 and therefore never
wider than what was applied.

The gate fails closed: a read that fails leaves the last document standing for at most one gate
session lifetime, and past that the gate refuses with an `ERROR` rather than verifying against a list
that may have been narrowed an hour ago. A generation that goes backwards is refused outright, and so
is a document that does not canonicalise to the hash it names.

### `GET /internal/console/facts` — what this node is running of each standard

The document behind the Overview's "Standards in this node" table (ADR-010 §9, SUP-1387). One entry
per standard id — the eight the console's chips name, so a chip cannot exist without a row — and
each entry is a fact or `null`.

| id | What the node serves | Read from |
|---|---|---|
| `cedar` | engine version, Cedar language version, the meaning hash in force | the installed `@cedar-policy/cedar-wasm`, and `policy.loaded` |
| `rats` | the evidence digest the pack declares, the cloud and API build that collect it, the last peer that attested this node | the signed pack, and this node's responder-side `handshake.outcome` receipts |
| `oauth` | the passport profile and the draft it is compatible with; the issuer and client where the pack names a provider | `packages/passport`, `trust.identityProvider` |
| `otel` | SDK version, the receipt key's `kid`, how many receipts this node has written | the installed `@opentelemetry/sdk-trace-base`, the recorder, the projection |
| `mcp` | the records server's own name and version, the client's SDK version, the tools it advertises | the MCP initialize result and tool list, over loopback |
| `a2a` | SDK version, the Agent Card's protocol version and URL, the schemas this node accepts | the installed `@a2a-js/sdk`, `A2A_PROTOCOL_VERSION`, `SCHEMA_NAMES` |
| `spiffe` | the stable SPIFFE id and this process's instance | `identity.json` |
| `guardrails` | the library version, the configuration hash the officer signed, and what the last completion's rails did; `null` where the pack signs no rails | `GuardrailsService.facts` (§8, SUP-1394) |

Three properties hold over the whole document, and each is what a row on an evidence screen has to
earn:

1. **A version is the installed package's.** It is read at start from the manifest of the package
   this process actually loaded (`apps/node/src/console/installed-version.ts`), never from a
   constant — a hard-coded version is a fact about the day it was typed. ADR-010 §9's own recipe,
   `require('<package>/package.json')`, does not work here for three independent reasons: pnpm's
   layout puts a transitive dependency out of reach, `@cedar-policy/cedar-wasm` and `@a2a-js/sdk`
   export no manifest, and `@modelcontextprotocol/sdk` exports one that is a `{"type":"module"}`
   stub. A version that cannot be read is **absent**, and the row shows the rest.
2. **`null` is an answer.** A laboratory with no dataset has no records server, a node that has
   loaded no signed set has no Cedar facts, and no pack names rails. The screen draws those as "not
   in this deployment" and shows nothing else: a table listing a library this Pod does not contain
   would be marketing on the one screen that cannot carry any.
3. **No sentence is in it.** Rule 1 again: the node serves `tools: ["search_notes", …]` and
   `receipts: 412`, and `3 tools` and `412 receipts` are composed by the dashboard
   (`apps/dashboard/src/lib/standards.ts`). Every value on the document is one word.

The `guardrails` entry is `guardrailsFactsSchema` of `guardrails.ts` verbatim — the shape SUP-1394
declared for this table and for `verify` — rather than a second shape for the same rails, and it is
served by the service that loads them: the hash is recomputed over the mounted configuration at
start-up and the node refuses to start when it differs from the one the officer signed, so a version
on that row is a version this Pod is running. Its `lastOutcome` is served and not drawn on the
Overview: what the rails did to one completion is a receipt.

Two facts ADR-010 §9 lists are deliberately not served. The **attestation type** (`challengeType`)
lives in the evidence document the cloud serves, which peers read and this process never does — a
node does not attest itself (ADR-009), and a challenge type taken from a chart value would be a
claim about hardware on an evidence screen. The boundary **generation** arrives with the sealed
state of ADR-010 §3 (SUP-1380); until a node keeps generations there is none, and `0` would claim a
history it does not have. The id of the OAuth row is `oauth`, which is what the console's own
standard set calls it (`operator.standards`); §9's table wrote `oauth21`, and one spelling is the
point of there being one set.

### `POST /internal/console/sessions` — a session is signed state

Mints the session id `s-<ulid>`, opens a receipt store for it, writes `sessions/<id>.json` signed by
the organization signing key, records `session.started` with the parameters' hash and the operator's
subject hash, and runs the opening act **with those parameters** (ADR-010 §5.1). The id travels to
every responder in `HandshakeHello.requesterSessionId`, so each of them files its half of the
exchange under it and `verify --from` merges the parts without five deployments having been
configured with one `COHORT_SESSION_ID`.

`requestedBy` is optional and the operator console sends none (SUP-1420): who started a session is
the token's subject, as an opaque hash the node takes off the token it verified, and a name in this
body would be the one field §2.3 keeps out of the record appearing in the request that makes it. It
stays for the clients that already send it.

`parameters` is optional and its absence means the signed brief's own, which is the act a deployment
runs at bootstrap. What it carries is the four things an operator chooses — `peerOrganizations`,
`attributeClasses`, `outputKind` and `criteria` — and not one thing more: where a peer is, which
digests are approved for it, the dataset, the purpose, the sample floor and the rounding width stay
the officer-signed pack's and the brief's, because an operator who could lower a floor from a
session screen would be editing the boundary from it.

Every parameter is checked against what the officer signed **before** anything is minted, and one
the signed set makes uncheckable is a 422 naming the field: a peer the pack does not approve
(`parameters.peerOrganizations`), an attribute class the signed entity set does not declare
(`parameters.attributeClasses`), an output kind no permit policy of the set in force names
(`parameters.outputKind`), a criterion outside the published vocabulary (`parameters.criteria`).

202 and not 200: by the time it answers the session exists — the id is minted, the document is signed
and the receipt is in its store — but the act runs off the request, because a handshake per
laboratory plus a model call per note is minutes of work and a console must not hold a connection
open for it. The console reads what happened off the receipt stream of the id in the answer. Two
answers carry `accepted: false` and a reason rather than a status code: `no-study-brief` (this
deployment asks nothing, which is three of the five organizations and is not a fault) and
`already-running` (one act at a time, so the same brief is not driven against the same laboratories
twice — `CohortDriverService.acting`); both name the bootstrap session, because nothing was minted.

A deployment whose pack names no identity provider holds no signing key and writes no document: it
applies nothing, and an unsigned file where a reader checks a signature would be a claim with
nothing behind it. The session still runs and `session.started` still carries the parameters' hash
(§7.4).

### `POST /internal/console/sessions/:id/stop`

Closes this node's agreements for that session and records one end to it: a `session.closed` per
agreement with `reason: operator.stopped` and one `session.stopped` (ADR-010 §5.1, §4.2). The
agreements are not revoked — that would be a new outcome and a new stage — they stop existing, so a
message that arrives afterwards meets the path that already exists for "no agreement matching the
message" and the peer re-handshakes.

200, because by the time it answers they are gone. A second stop closes nothing and writes nothing,
and answers without a `receiptSpanId`: the stop that happened is the one with the receipt, and a
second span would make the session's rail read as two ends to one session. A re-run is a new session
with parameters of its own, so there is no counterpart that reopens one. 404 for an id this node
holds no store for.

**A stop closes the session's boundary: nothing *new* is admitted or sent under it.** A run still
going asks no further peer rather than handshaking another organization under a stopped id, no
result crosses, and a caller whose hello names a stopped session is refused at `error.pre-check`
with the refusal filed under the default store — it re-handshakes into a session of its own, which
is what the peer was going to do anyway. Without those, a stop was a fifteen-minute hiccup: the
agreements came back on the next handshake and new exchanges kept being admitted after
`session.stopped`.

What a stop does **not** do is cancel work already running. An agent half-way through a corpus
keeps writing `agent.tool.call` and `agent.conclusion` through the exchange it was bound to, and a
PSI party finishes its round, so a stopped session's rail may still gain the tail of a step that was
in flight. That is deliberate: a receipt is evidence of something that happened, and dropping the
tail would leave a bundle whose spans stop mid-step with nothing saying why. Cancelling interior
work is a separate decision (CTO review of SUP-1403).

409 for `COHORT_SESSION_ID` itself. The session this deployment falls back to cannot end: the
bootstrap act files there, and so does every exchange no caller named a session for, every refusal
of an envelope this node could not read, and the start-up `policy.loaded`. Stopping it would close
those agreements, publish it as stopped and then go on writing into it.

`closed.gateSessions` counts the **gate** sessions those agreements were being driven from, which is
not the `sessionId` beside it: an agreement binds a gate session on its first message, so one nobody
has sent a message on closes no run. `BoundaryApplied.closed.sessions` counts the same thing under
the shorter name, where no `sessionId` sits beside it to be confused with.

## What the frontend reads somewhere else

Two rows of the SUP-1309 hand-off table are not endpoints of this node, and
deliberately so. They are listed here because a reader of that table will come looking.

| Row | Where it comes from | Why not from the node |
|---|---|---|
| `VerifyCheck[]` — the ten steps and their state | `cohort-agent verify --json`, which already emits every check of every step | A verdict is what a reader concluded over a published bundle. A node that served its own would be asserting the one thing the proof surface exists not to take on trust — the same reason the sessions list has no `verdict` column of the node's own. |
| `ReceiptGroup[]` — receipts grouped by act, attributes verbatim | the session bundle: `GET /internal/receipts/:sessionId/*path` on the node, or `/.well-known/cohort-agent/receipts/:sessionId/*path` on the gate (SUP-1269) | The attributes have to be the signed bytes a reader can re-hash, which is the bundle; a second copy of them shaped for a screen would be a document whose attributes nobody can check. Grouping them by act is the frontend's own act machine. |

The receipt stream is deliberately *not* those attributes: it carries the few a
sentence may interpolate, and the Receipts view reads the bundle for the rest.

## Where SUP-1312 aligns to this

`packages/schemas/src/console.ts` is the node contract; the frontend aligns to it, not the other way
round (CTO, 2026-12-29). The points where the `feature/SUP-1312-product-frontend` branch's own
`product.ts` differs, and what wins:

| The frontend branch has | This contract | Why |
|---|---|---|
| `GET /internal/session/verify` | no such endpoint | A node does not report its own verdict; `cohort-agent verify --json` does. |
| a per-receipt `attributes` and `durationMs` on the stream | the four attributes a sentence may interpolate | The attributes a reader can re-hash are the signed bytes of the bundle, which is what the Receipts view reads. |
| `cedarSource` | `source[]`, one entry per file | A policy set is several files and a reviewer reads each under its own name. |
| a peer's last request off an `egress.message` | `lastRequest` on `GET /internal/console/peers` | It is what *this node admitted*, not a value read off a message. |
| `durationMs` on a sessions row | `endedAt?` | A duration from the node's clock grows after the session has ended. |

Only one of the two schema files reaches `main`.

## What is unchanged

- **The receipt format.** No new span name, no new attribute. Everything above is a projection of
  receipts the node already writes (ADR-006).
- **`verify`.** Its output and its ten steps are untouched.
- **The boundary.** Nothing in this work can change a policy set or a pack at runtime, by
  construction and not by discipline.
- **Nothing new crosses an organization boundary.** The stream and the console are local to the
  organization's own node; the gate relays none of it.
