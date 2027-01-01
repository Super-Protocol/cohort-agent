# What the product surface reads from a node

The contract is [`docs/product-surface-contract.md`](../../../docs/product-surface-contract.md)
and the schemas are `packages/schemas/src/console.ts` (SUP-1313). There is one contract document
and this is not it; what follows is only the frontend's side of it.

| Route | Document | Fills |
|---|---|---|
| `GET /internal/console/identity-provider` | `identityProviderSchema` | the sign-in page: which provider, and what to call it |
| `GET /internal/console/whoami` | `whoamiSchema` | who is signed in, their role, and the subject hash a receipt would carry |
| `GET /internal/session` | `nodeSessionSchema` | the Session Room's perimeters, channels, four checks, sealed exchange, answer — via `composeBoard` |
| `GET /internal/session/receipts` | `sessionReceiptStreamSchema` | the session rail |
| `GET /internal/console/sessions` | `sessionListSchema` | the sessions list |
| `GET /internal/console/sessions/template` | `consoleSessionTemplateSchema` | what a start may be built out of (SUP-1420) |
| `GET /internal/console/boundary` | `consoleBoundarySchema` | the boundary sentence and the Cedar beside it |
| `GET /internal/console/peers` | `consolePeersSchema` | the peers table, including each peer's last request |
| `GET /internal/console/settings` | `consoleSettingsSchema` | all three settings screens: the document in force, `editableBy`, and what has been changed |
| `GET /internal/console/data-sources` | `consoleDataSourcesSchema` | the datasets screen's list, joined to the signed entity set — **operator** |
| `GET /internal/console/ledger` | `ledgerSchema` | the organization screen's signing key, and the ones it succeeded |
| `GET /internal/console/settings` | `consoleSettingsSchema` | the settings screen, with `editableBy` deciding which control is drawn |
| `GET /internal/console/data-sources` | `consoleDataSourcesSchema` | the datasets an operator may bind (`operator`, not `viewer`) |
| `GET /internal/receipts/:sessionId/*path` | the session bundle | the receipts view: attributes verbatim, and each span's duration |

`GET /internal/console/export` and `POST /internal/console/import` (`consoleExportSchema`,
`setImportedSchema`) are an officer's recovery path — the archive of both chains, and the import that
brings the applied boundary, the peers and the history back after a listing version move or a boot of
the confidential VM. Both are on the organization's Settings screen since SUP-1429, relayed through
`GET /api/console/export` and `POST /api/console/import` (`src/server/console-archive.ts`).

Two things about the export are unlike everything else on this surface. It is a **file**, answered
behind a link with `content-disposition` rather than read by a `fetch`: what the officer wants is
something on their disk. And its bytes are **relayed, not parsed** — every document in the archive is
its own evidence, its signatures are checked over canonical text on the far side, and a Zod
round-trip in this container would put this build's schema between the node that signed a document
and the node that will verify it. Every other document on this surface is parsed on the way through;
this is the one that must not be.

The export with `?includePrivate=true` is a file of access tokens and needs an authentication inside
ten minutes, which `StateArchiveService` enforces and the screen asks for first. The contract for
both is in [`docs/product-surface-contract.md`](../../../docs/product-surface-contract.md).

## The writes, and what the screen does with each answer

Four screens behind the sign-in **change** something — the boundary editor (SUP-1400) and the three
settings screens (SUP-1405) — and all four are built the same way: a `Live*` client component drives
the node's routes through relays of this container, and the page component it renders holds no state
at all.

| Route | Relay | Body / answer |
|---|---|---|
| `POST /internal/console/boundary/preview` | `POST /api/console/boundary/preview` | `boundaryPreviewSchema` → `boundaryPreviewedSchema`: the compiled Cedar, the hash the set would have, what applying it would close. Nothing is signed and nothing is written |
| `POST /internal/console/boundary/apply` | `POST /api/console/boundary/apply` | `boundaryApplySchema` → `boundaryAppliedSchema`: 200 means the generation is on the state volume, the receipt is in the ledger and both engines evaluate the new set |
| `POST /internal/console/settings/apply` | `POST /api/console/settings/apply` | `settingsApplySchema` → `settingsAppliedSchema`: one **section**, with `baseGeneration`. 200 means the signed document is on the state volume, the receipt is in the ledger and the next model call reads it |
| `POST /internal/console/keys/rotate` | `POST /api/console/keys/rotate` | `keyRotationRequestSchema` → `keyRotatedSchema`: a generation of its own, carrying both keys' signatures. Nothing is re-signed |
| `GET /internal/console/boundary` | `GET /api/console/boundary` | the same document the page rendered on the server, re-read in the browser after a 409, after an apply, and after a write whose answer was lost |
| `GET /internal/console/settings` | `GET /api/console/settings` | the same, for the three settings screens |
| `GET /internal/console/data-sources` | `GET /api/console/data-sources` | the dataset list, re-read with the settings after a bind — `bound` is on it too, so a stale list would mark the previous dataset beside a receipt saying otherwise |
| `GET /internal/console/ledger` | `GET /api/console/ledger` | re-read after a rotation **and after an import**, because both move the key the next document is signed with and the list of keys it succeeded |
| `POST /internal/console/import` | `POST /api/console/import` | `consoleExportSchema` → `setImportedSchema`: both chains back in force as a new generation here, with a `set.imported` receipt. The widest officer write there is, anchored on the officer key of the pack this node runs with |
| `GET /internal/console/export` | `GET /api/console/export` | the archive, as a download. Not parsed — see above. **Fetched** since SUP-1447, with the anchor left in place: a `download` navigation has nowhere to bring a refusal back to |

**Which role may change which section is served, not written here.** `editableBy` comes with the
settings document precisely so this container keeps no second table of it (ADR-010 appendix): the
node is the enforcement point, and a screen that decided from its own copy would draw a button the
node answers 403 to. `src/lib/operator.ts`'s `REQUIRED` therefore has **no row for a settings
section** — what is left in it is the writes the node does not describe in a served document.
`mayChange` is what the three settings screens ask.

A read that fails is absent; a **write** that fails is not, and this is the one place on the surface
where the difference is the product. Each answer has a screen of its own:

| The node answers | The screen |
|---|---|
| 409 `stale-boundary` with `currentHash` | re-reads the boundary and says the screen moved. It never retries: the sentence the officer was looking at is not the one running, and retrying would apply a change they were never shown |
| 409 `stale-generation` with `currentGeneration` | the settings counterpart, and the counter is **one counter for the whole organization**: a boundary apply, a peers apply and a settings apply all move it (§3.3), so a settings screen drawn before somebody else's *boundary* change is stale too. Re-reads, says so, and never retries |
| 422 `uncheckable` with `field` | the validator's own message, verbatim, with the field beside it, and nothing applied |
| 403 with `requiredRole`, `reason: 'role'` | relayed as itself. The node accepted the token and will not let this person do this, and the screen for it is the page without the control on it |
| 403 with `requiredRole`, `reason: 'stale-auth'` | **its own state, and not a failure.** The node answered, nothing was applied and nothing could have landed, so the screen says so and offers the step-up — never a re-read. The settings screens ask for the step-up *before* the draft as well, but `whoami` is re-read every thirty seconds, so an officer whose `auth_time` crosses ten minutes mid-draft still meets this. A 401 shares the state, because the dashboard's own session being gone has the same remedy |
| 401, or 403 with no role | the door: `NodeRefused`, and the browser goes back to the sign-in page |
| 404 `no-identity-provider` / `not-editable` | the read-only screen with *edit the files and re-sign* (ADR-010 Q19). The `editable` flag on the boundary document says so before any write is attempted |
| nothing at all | the boundary is re-read, because an apply whose answer was lost may have landed. A retried apply is answered by the node with the generation it already applied (§6, replay) |

**One read is not absent either: the archive download** (SUP-1447). Every other read on this surface
answers a question the screen can ask again, so a failed one is a screen with no document on it. A
download is an **act** an officer performed, and the answer to it is the file or a reason — so
`downloadArchive` reads a refused one with the same function a write's is read with, and
`OrganizationPage` draws it under the download it belongs to. Three of the rows above are reachable
on it (403 `stale-auth`, 403 `role`, and *nothing at all*); everything else the node might answer
folds into one panel that prints the node's own sentence and the code beside it, which is what the
500 of SUP-1445 needed and did not have. Not `SectionRefusalPanel`: every branch of that panel is
about a signature, and a download asks for none.

Two things this container deliberately does not do on a write: it does not parse the body (the node
is the only parser that matters, and a second one would answer 400 where the enforcement point would
have answered 422 with a field in it), and it does not check the role, the freshness of the
authentication, the base hash or the base generation. All four are the node's, and a copy of any of
them here would be a second enforcement point that can drift from the first.

The one exception, and it is about JSON rather than about policy: a sampling field holds **text**,
and `samplingBody` sends a number where the text is one and the text itself where it is not. `NaN`
is `null` over JSON, so sending it would have the node refuse a field nobody typed into instead of
the one somebody did; the text travels, and `modelSamplingSettingsSchema` names the field in its own
sentence. The *bounds* on those numbers are the node's, and a value out of range comes back as the
node's own message (`src/lib/settings-draft.spec.ts`).

The write timeout is its own number — 30 s in `src/server/console-write.ts`, which is the one relay
every console write goes through, not the 2 s that bounds a board poll. An apply compiles a Cedar set, validates it in cedar-wasm's strict mode, signs
the manifest, writes the sealed generation and emits the receipt before it answers.

## Every one of these needs the person's own token

Since SUP-1379 the node requires an access token on every route above — `viewer` included — and
this container is the OIDC client that obtains one (ADR-010 §1.1). The division matters for anybody
reading this file: the **node** decides, the dashboard forwards. `src/server/session.ts` resolves
the session on each request and each stream tick, refreshes the access token while the refresh
token lasts, and hands `src/server/node-source.ts` the bearer to send. A 401 or a 403 from the node
is read as an absent document, like any other failed read, and whether the person belongs at a
sign-in page instead is decided once — by the session — rather than by each of six reads.

One read is above a role rather than behind the door, and `readDocument` tells the two apart by the
node's own `reason`: `GET /internal/console/data-sources` is an **operator's** (ADR-010 appendix), so
a viewer meets a 403 with `reason: 'role'` on a sign-in that is working. That is an **absent
document** and the screen draws the absence — what is bound is still on the settings document, which
every role reads. `reason: 'no-role'` stays the door: that account holds no role at all, and an
officer grants one in the identity provider.

`GET /internal/console/identity-provider` is the exception and needs no token: a sign-in page has to
be drawable before anybody is signed in. It answers 404 on a deployment whose pack names no
provider, and that deployment then has no door at all and behaves as it did before stage 2.

Two things the node deliberately does not serve, and where the frontend gets them instead:

- **The verdict and the ten checks** come from `cohort-agent verify --json`, run **outside this
  deployment**. See "The verdict" in `README.md` for why it is not run in this container. It
  reaches the screen two ways, and the two are held to different standards on purpose:
  - **A reader loads the report in the browser** (SUP-1355), with no redeploy. Nobody vouched for
    that file, so the screen checks it is a verdict over the session the node is serving — its
    session id, the organizations the bundle manifest names, and a window containing that
    manifest's `startedAt` — and refuses it in one line otherwise (`src/lib/verify-report.ts`).
  - **An operator mounts one** through `COHORT_VERIFY_REPORT_PATH` / `_URL`, for a stand that
    should always show the same verdict. `src/server/product-source.ts` checks the session id and
    nothing else, because an operator who puts a report in the chart is vouching for it — and a
    stand deliberately mounts a verdict over a *recorded* session onto a live one of the same
    name, which the browser path would correctly refuse (`e2e/screens-whole.spec.ts`).

  Until a report arrives the screen says what the session **is** — running, or ended, with the
  receipt count — and never that nothing has happened: the node's `sessionListSchema` row for this
  session is where the end comes from.
- **A receipt's attributes** come from the session bundle, because the attributes a reader can
  re-hash are the signed bytes and not a second copy shaped for a screen.

Every document is parsed against the published schema before anything is rendered, and a document
that did not arrive, or arrived malformed, is read as **absent**: the screen renders the absence
rather than a placeholder. `src/server/product-source.spec.ts` holds those cases.

## The opening act draws the pack, not a handshake

A session has a first moment, and the Session Room is not empty in it: the laboratories column is
drawn from `approvedPeers` on `GET /internal/session` before anything has been contacted (SUP-1352).
Two signed documents fill it and no third — the pack's peer list, and the role the officer's own
`entities.json` gives each approved agent, which is one of the files the policy set's signed
manifest hashes. So the column labelled *Laboratory* draws the peers this organization's officer
called laboratories, and the organization that asks is not one of them, whoever that turns out to be.

What a pack entry is **not** is a verification. `composeBoard` marks these entries `approvedOnly` and
gives them four `pending` checks, no outcome, no observed digest and no channel; everything on that
list is something a node had to check about somebody, and nothing has been checked yet. Anything
counting what the session has done reads the flag rather than the length of the column — the act is
the clearest case, because a pack of three laboratories would otherwise put every session in the
laboratory act before it had sent a byte.
