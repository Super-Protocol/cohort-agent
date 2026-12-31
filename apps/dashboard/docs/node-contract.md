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
| `GET /internal/console/boundary` | `consoleBoundarySchema` | the boundary sentence and the Cedar beside it |
| `GET /internal/console/peers` | `consolePeersSchema` | the peers table, including each peer's last request |
| `GET /internal/console/settings` | `consoleSettingsSchema` | the settings screen, with `editableBy` deciding which control is drawn |
| `GET /internal/console/data-sources` | `consoleDataSourcesSchema` | the datasets an operator may bind (`operator`, not `viewer`) |
| `GET /internal/receipts/:sessionId/*path` | the session bundle | the receipts view: attributes verbatim, and each span's duration |

## Every one of these needs the person's own token

Since SUP-1379 the node requires an access token on every route above — `viewer` included — and
this container is the OIDC client that obtains one (ADR-010 §1.1). The division matters for anybody
reading this file: the **node** decides, the dashboard forwards. `src/server/session.ts` resolves
the session on each request and each stream tick, refreshes the access token while the refresh
token lasts, and hands `src/server/node-source.ts` the bearer to send. A 401 or a 403 from the node
is read as an absent document, like any other failed read, and whether the person belongs at a
sign-in page instead is decided once — by the session — rather than by each of six reads.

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
