# What the product surface reads from a node

The contract is [`docs/product-surface-contract.md`](../../../docs/product-surface-contract.md)
and the schemas are `packages/schemas/src/console.ts` (SUP-1313). There is one contract document
and this is not it; what follows is only the frontend's side of it.

| Route | Document | Fills |
|---|---|---|
| `GET /internal/session` | `nodeSessionSchema` | the Session Room's perimeters, channels, four checks, sealed exchange, answer — via `composeBoard` |
| `GET /internal/session/receipts` | `sessionReceiptStreamSchema` | the session rail |
| `GET /internal/console/sessions` | `sessionListSchema` | the sessions list |
| `GET /internal/console/boundary` | `consoleBoundarySchema` | the boundary sentence and the Cedar beside it |
| `GET /internal/console/peers` | `consolePeersSchema` | the peers table, including each peer's last request |
| `GET /internal/receipts/:sessionId/*path` | the session bundle | the receipts view: attributes verbatim, and each span's duration |

Two things the node deliberately does not serve, and where the frontend gets them instead:

- **The verdict and the ten checks** come from `cohort-agent verify --json`, run **outside this
  deployment**, and reach the dashboard as that report (`COHORT_VERIFY_REPORT_PATH` or
  `COHORT_VERIFY_REPORT_URL`). See "The verdict" in `README.md` for why it is not run in this
  container.
- **A receipt's attributes** come from the session bundle, because the attributes a reader can
  re-hash are the signed bytes and not a second copy shaped for a screen.

Every document is parsed against the published schema before anything is rendered, and a document
that did not arrive, or arrived malformed, is read as **absent**: the screen renders the absence
rather than a placeholder. `src/server/product-source.spec.ts` holds those cases.
