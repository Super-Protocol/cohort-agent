# ADR-010: Operator console — OIDC roles, enclave-held signing on authorized requests, durable state, peer visibility, threat model

Status: proposed (SUP-1376, stage 1 of SUP-1375); for review by the Developer and DevOps on the
pull request and by the Design Engineer for the flows it implies (SUP-1377). Date: 2026-12-31.

Numbered 010 because ADR-009 is the dashboard-on-live-node-state decision; the issue that asked
for this record called it ADR-009 before that was checked.

## Context

Cohort Agent today is a read-only product. The Session Room, Receipts and verify show what the
node did; the Organization Console's writes **record proposals** and apply nothing
(`docs/product-surface-contract.md`, rule 2; `apps/node/src/console/console.service.ts`). That was
the right rule for a node whose boundary and approvals are two documents a privacy officer signs
out of band: the Cedar policy set (`policy-set.sig`, ADR-003 item 6) and the `trust` section of
the organization pack (`trustSignature`, ADR-001 item 4). The browser holds no key, so a browser
could not apply anything without turning the officer's signature into decoration.

Denis reviewed the live stand on 2026-12-31 and ruled that this must become a real operator
product, immediately, with login through OIDC and Keycloak deployed alongside each organization
(SUP-1375). The honesty rules do not move: nothing on screen the node did not sign or record, a
non-engineer understands every screen in ten seconds, and `verify` must still replay every
decision against the set it finds in the bundle.

Facts that shape the decision, read from `main` at `6bbc2e8`:

- Three keys exist and none persists: the identity key and the receipt key are generated in the
  `node` process at start, non-extractable, published in `identity.json` and bound to Deployment
  Evidence by the peer's observation over a pinned channel
  (`apps/node/src/identity/node-identity.service.ts`, ADR-001 item 3, ADR-006 item 3). The
  officer's key never enters the deployment; only its public half does (`pack.officer.jwk`).
- The pack and the policy set are two Secrets mounted whole, read once at start by both `gate`
  and `node`, and never re-read (`apps/gate/src/trust/trust.module.ts`,
  `apps/node/src/boundary/boundary.service.ts`). `TrustStore` is immutable after `load`.
- The receipt store is an `emptyDir` (`listing/chart/values.yaml`, `receipts:`): a bundle is
  published, not kept, and a restart starts a new session. A change receipt written there would
  not survive the restart that follows it.
- The meaning hash already travels: `HandshakeHello.callerPolicyHash` is recorded by the gate
  (`apps/gate/src/handshake/handshake.service.ts:165`), both sides' `handshake.policy.evaluate`
  spans carry `policy.hash`, every passport carries `policy.hash`, and the admitted agreement
  (`AdmittedExchangeStore`) and the gate session (`SessionStore`) both live fifteen minutes.
- `jose` is already a dependency of `packages/boundary` and `apps/verify`; Next.js 15 serves the
  dashboard from a server process of the node's own Pod (ADR-009 item 6), so the browser never
  needs to hold a token.
- The marketplace catalog already runs Keycloak as a component with Deployment Evidence of its
  own (`charts/conversational-analyst-identity`, Keycloak chart 24.4.10, `-XX:-UseBASE64Intrinsics`
  for CVE-2026-114938), and already runs `PersistentVolumeClaim`s inside cluster spaces
  (`charts/confidential-clinical-documentation/templates/pvc.yaml`).
- A listing version has one evidence digest per collecting-cloud API build, and anything in the
  Pod spec moves it; anything in an excluded ConfigMap `/data` or in a Secret does not (ADR-007
  item 6, `docs/deploy-your-organization.md`).

## Decision

### 1. Identity and roles

1. **OIDC, Authorization Code with PKCE, with the dashboard server as the client.** The
   dashboard container is a confidential OIDC client: it redirects the browser to the
   organization's issuer, exchanges the code on the server, and keeps the ID token, the access
   token and the refresh token in a server-side session referenced by an `HttpOnly`, `Secure`,
   `SameSite=Lax` cookie. No token ever reaches browser JavaScript. Every write the dashboard
   forwards to the node over loopback carries the access token as `Authorization: Bearer`.
2. **The node is the only enforcement point.** `apps/node` validates the token on every
   `/internal/console/*` and `/internal/session/*` request: `iss` equals the configured issuer,
   `aud` (or `azp`) names the configured client, the signature verifies against the issuer's JWKS
   (`jose` `createRemoteJWKSet`, discovered from `/.well-known/openid-configuration`, cached and
   refreshed on an unknown `kid`), `exp`, `nbf` and `iat` are inside a 60-second skew, and the
   role claim yields exactly one of `officer`, `operator`, `viewer`. A request with no token is a
   401; a token without the role a path needs is a 403 with the required role named. The
   dashboard's role-aware rendering is a convenience derived from `GET /internal/console/whoami`,
   never a control.
3. **The identity provider is signed state, not a form field.** Who may authorize a change to an
   organization's boundary is a trust decision of the same class as which cloud roots are pinned
   and which digests are approved. It therefore lives in the pack's signed `trust` section as
   `trust.identityProvider` — `issuer`, `clientId`, `roleClaim` (a JSON pointer, default
   `/realm_access/roles`), `roles` (the three realm role names, default `officer`, `operator`,
   `viewer`, which is what SUP-1378 creates), optional `evidence` (see §6) — and can afterwards be
   changed through the console as an organization setting (§5), under the officer role and
   recorded like every other change. The client secret is a credential, so it goes where the
   Router key went: `credentials.oidcClientSecret`, the unsigned sibling (SUP-1296). **The listing
   gains no identity-provider parameter**, and the form stays two hostnames and one document.
   SUP-1379 and SUP-1384 said "listing parameters: issuer, client id, client secret, role claim";
   this record overrides that wording. The dashboard reads the provider from the node
   (`GET /internal/console/identity-provider`, unauthenticated on loopback, so a sign-in page can
   be drawn before anyone is signed in) and the client secret from the pack Secret, which the
   chart now mounts into the dashboard container read-only as it does into the other three.
4. **Roles.**

   | Role | May |
   |---|---|
   | `viewer` | Read every screen: Session Room, Receipts, verify reports, the console pages. |
   | `operator` | Everything `viewer` may; start, stop and re-run sessions; bind the data source; change agent sampling settings; export receipts. |
   | `officer` | Everything `operator` may; apply a boundary; approve and revoke peer versions; change the model endpoint; change organization settings including the identity provider and the officers; rotate the organization key; export and import the signed set. |

   Roles are read from the token and from nowhere else. A role a request body names is ignored.
5. **What stays public, and what goes behind the login.** Public on the node hostname, unchanged:
   `/.well-known/swarm-evidence` (the platform's), `/.well-known/cohort-agent/identity.json`,
   `/.well-known/agent-card.json`, `/a2a/handshake/*` and `/a2a`, `/public/status`,
   `/.well-known/cohort-agent/receipts/<session-id>/` and the new
   `/.well-known/cohort-agent/ledger/` (§3). Everything on the board hostname — the Session Room,
   Receipts, the verify reader, the console and the SSE stream behind them — requires a session,
   including for `viewer`. ADR-009's consequence about the unauthenticated board hostname is
   thereby closed. Keycloak's default Keycloak-side session controls (idle and max lifetime) are
   the organization's; the dashboard honours `exp` and refreshes silently while the refresh token
   is valid, then returns to the sign-in page.

### 2. Signing on an authorized request

1. **A fourth key: the organization signing key.** Generated inside the `node` process on first
   start with WebCrypto (ES256, non-extractable in memory), published in `identity.json` as
   `keys.signing {kid, jwk}` beside the identity and receipt keys, and so bound to Deployment
   Evidence in exactly the way those two are: served by the attested deployment on the hostname
   whose TLS leaf is in its evidence, observed by a peer over a pinned channel, recorded in that
   peer's signed `handshake.peer.identity` span (`peer.signing_key_kid` is added to the three
   attributes of ADR-006 item 3). It is persisted only wrapped (§3); the private key never
   leaves the process in clear and no endpoint returns it.
2. **Apply = compile, evaluate, sign, record, switch — atomically, in that order.** An officer's
   authorized `POST /internal/console/boundary/apply` carries the sentence slots (the same
   `BoundaryChangeRequest` the proposal endpoint takes today), the `basePolicyHash` the officer
   was looking at, and a `reason`. The node compiles the slots to Cedar through the one compiler
   it already has in reverse (`boundarySlotsOf` reads; `boundaryOf(slots)` writes the same five
   policies with `@id` and `@summary` annotations), validates the set against the schema with
   cedar-wasm, computes the meaning hash, refuses if `basePolicyHash` is not the hash in force
   (compare-and-swap; a stale screen is a 409 with the current hash), writes the manifest
   `policy-set.json` and signs it with the signing key into `policy-set.sig` — the same file
   layout ADR-003 item 6 fixed, so `loadPolicySet` and `verifyPolicySet` keep working with the
   signing key where the officer key was — and then, in the same critical section, writes the
   durable record (§3), emits the receipt, and swaps the `BoundaryEngine`. A failure before the
   swap leaves the previous set in force and nothing half-written; the receipt is written only
   for a set that is in force.
3. **The receipt.** New span `boundary.applied`, signed with the receipt key like every other,
   attributes: `policy.previous_hash`, `policy.hash`, `policy.version`, `policy.signer_kid` (the
   signing key), `actor.role`, `actor.subject_hash` = `sha256(iss + "|" + sub)`, `actor.token_hash`
   = `sha256(access token)`, `actor.token_jti`, `actor.auth_time`, `idp.issuer`, `idp.kid` (the
   JWKS key that verified the token), `idp.evidence_digest` when §6 pins one, and
   `change.reason_hash`. No name, no e-mail, no free text: the receipt is published. The same
   shape, with its own span name, records every other applied change: `peers.applied`,
   `settings.applied`, `session.started`, `session.stopped`, `key.rotated`, `console.initialised`,
   `state.restored`, `set.imported`.
4. **What this changes versus ADR-003.** ADR-003 rejected "signature by the node's key instead of
   a human key" because then the policy would be just configuration the deployer chose. That
   rejection stands for an *unauthenticated* node key. What changes is that the node signs only
   on a request it has authenticated to a named human role, and records who, when, from which
   issuer, and what moved. The chain of custody becomes: officer key (out of band) signs the pack,
   which names the identity provider and the original policy set; the identity provider
   authenticates the officer; the attested node verifies that token and signs the new set; the
   receipt binds the two. The officer's **identity** is attested by the identity provider, not by
   hardware; the **signing** is attested by the deployment's evidence; the **content** is the
   meaning hash both peers compare. A policy set signed by the signing key with no
   `boundary.applied` receipt behind it is not a set this node ever ran, and `verify` says so.
5. **What `verify` checks** (additions to ADR-006 decision 6, as step 5a and 3a):
   - 3a. `identity.json` lists a signing key, and a peer's `handshake.peer.identity` span attests
     it was served on that host with that fingerprint ("attested by observation of <peer>").
   - 5a. For every policy set in `policies/<org>/`: if `policy-set.sig` verifies with the pack's
     officer key, it is the origin set and the line reads as today. Otherwise it must verify with a
     signing key that `identity/<org>.json` lists (current or retired), and
     `policies/<org>/provenance.json` must contain an unbroken chain of `boundary.applied` records
     from a set the officer key signed to this one — each record a span in `spans/` with a
     signature in `signatures/`, whose `policy.previous_hash` is the preceding record's
     `policy.hash` — and each record's `actor.*` attributes present. The line is
     `boundary <hash>: applied through the console by an officer, authorized by <issuer>
     (identity attested by the identity provider, not by hardware); signed inside deployment
     <digest>`. A set signed by the signing key with no chain is FAILED; a chain whose origin the
     anchor's pack does not sign is FAILED; a chain that is present but whose identity provider
     evidence is not pinned prints `identity provider: not attested` in the "not proven" section.
   The token itself is **not** in the published bundle: it is a bearer credential and it carries
   personal data. `verify` checks the receipt's hash of it; the organization holding the private
   store (§3) can produce the token to an auditor who asks.
6. **Wording the UI may use.** "Applied by <display name> · signed by the node" (the display
   name comes from the dashboard session and the private store, never from a receipt);
   "Authorized through <issuer display name>"; "This change is receipt `<span id>`". The UI may
   not say "signed by the officer", "the officer's signature", "hardware-verified identity",
   "cryptographically proven officer", or "attested officer". The change-history line is
   "<when> · <who> · <what moved: minimum 10 → 15> · meaning hash <old12> → <new12>".

### 3. Durable state

1. **A PersistentVolumeClaim, `applied`, mounted at `/var/lib/cohort/state`**, `ReadWriteOnce`,
   1 Gi, same name in every deployment (`<fullname>-state`), so it is one more object in the
   rendered spec and moves the digest once per listing version, not per organization. The
   receipt store moves onto the same claim (`/var/lib/cohort/state/receipts`) and stops being an
   `emptyDir`, because a change receipt that did not survive the restart after it would be a
   receipt of nothing. The `Recreate` strategy already in the chart is what a `ReadWriteOnce`
   claim needs.
2. **Everything on the claim is sealed.** The platform delivers a Secret only into the TEE; a
   volume is outside it and a host operator can read and rewrite it. The pack's unsigned
   `credentials` sibling therefore gains `stateKey`, 32 random bytes the officer's tooling
   generates (`tools/make-pack.mjs`), and the node writes the state as AES-256-GCM envelopes
   keyed by `HKDF(stateKey, "cohort-agent/state/v1")`, with the file's own path and generation
   number as additional authenticated data so an envelope cannot be moved or replayed into another
   slot. A node that finds a claim it cannot open with its `stateKey` refuses to start — the same
   no-degraded-mode rule as a bad pack signature. The receipts under `receipts/` are already
   signed and are stored in clear, as they are published.
3. **What the state holds** (`state/v1/`): `keys.json` — the signing key wrapped (CryptoKey
   exported as JWK inside the envelope, re-imported non-extractable at start) and the retired
   signing public keys with their retirement records; `applied/<generation>/` — the policy set
   directory in force at that generation, with its manifest, signature and the `boundary.applied`
   record; `trust/<generation>.json` — the applied peers and approved digests, signed by the
   signing key, with the `peers.applied` record; `settings/<generation>.json` — organization and
   agent settings, signed; `sessions/<session-id>.json` — the parameters each console-started
   session ran with, signed; `private/actors.json` — the mapping from `actor.subject_hash` to
   the display name and e-mail the token carried, for the console's own history screen only;
   `private/tokens/<jti>.jwt` — the tokens that authorized changes, for the organization's
   auditor. Generations are monotonic and append-only; nothing is ever deleted.
4. **The pack is generation 0 and remains the anchor.** On first start with an empty claim the
   node bootstraps: the officer-signed policy set and the pack's `trust` section become
   generation 0, the signing key is generated, `console.initialised` is emitted. On every later
   start the node loads the newest generation, verifies its signature against `keys.json`, and
   verifies that the chain of records from generation 0 is unbroken and that generation 0 is the
   set and trust section the officer signed in the pack it was mounted with. A pack re-signed
   with a *different* officer key or a different origin set than the one on the claim is a
   deliberate reset by the organization and **wins**: the node archives the old chain under
   `superseded/<timestamp>/`, starts a new generation 0 from the pack, and emits `state.restored`
   with `reason: pack.superseded`. This is the out-of-band officer's emergency path and the only
   path that discards applied state.
5. **The evidence digest does not change with content.** The claim, its name and its mount are
   in the spec; its contents are not. `listing/tests/run.sh` gains the invariant "the state claim
   is the same object in both golden renders".
6. **Restart and rollback.** Restart re-loads the newest generation and emits `policy.loaded`
   with its hash, as today. Rollback is `apply` with the slots of a previous generation: a new
   generation whose meaning hash equals an older one, a new receipt; history is never rewound.
7. **Export and import.** `GET /internal/console/export` (officer) returns one archive: every
   generation's signed documents, `keys.json` public halves, the ledger receipts, `provenance.json`,
   and — only with `?includePrivate=true` — the private store. `POST /internal/console/import`
   (officer) accepts an archive produced by this node or by another deployment of this
   organization whose signing keys this node already lists as retired or current, verifies every
   signature and the chain, and applies the newest generation as a new generation here with a
   `set.imported` record naming the source. An archive signed by keys this node does not know is
   refused: moving an organization to a new deployment goes through a re-signed pack (§7), not
   through import.
8. **The ledger is published.** Organization-level receipts — `policy.loaded`,
   `console.initialised`, `boundary.applied`, `peers.applied`, `settings.applied`, `key.rotated`,
   `state.restored`, `set.imported` — are filed under the session id `ledger` and served like a
   session bundle at
   `/.well-known/cohort-agent/ledger/` (`manifest.json`, `spans/`, `signatures/`, `identity/`),
   unauthenticated, because "every change is a receipt" is a claim a peer must be able to check.
   They carry hashes, opaque subject hashes, roles and timestamps, and nothing a person is
   identified by. A session bundle copies the slice of the ledger its policy set depends on into
   `policies/<org>/provenance.json`, so a bundle stays self-contained.

### 4. Peer visibility

1. **A changed meaning hash reaches a peer at its next handshake, and no earlier.** Nothing is
   pushed. The caller announces its hash in `HandshakeHello.callerPolicyHash`; the responder
   records it and evaluates with its own set, whose hash goes into `handshake.policy.evaluate` and
   into the passport. Both sides compare the same canonical request against their own sets, as
   ADR-003 item 4 already requires, so a changed set changes the next decision without any
   protocol change. `PublicNodeStatus.policy.hash` (ADR-009) updates on apply, so a board or a
   peer's console reading `/public/status` sees the new hash within one poll.
2. **Apply closes what was agreed under the old set.** On `boundary.applied`, the node drops every
   `AdmittedExchangeStore` entry whose `policyHash` is not the new hash; on `peers.applied` that
   revokes a hostname or a digest, the node drops that peer's entries and tells its gate
   (`POST /internal/sessions/close`, loopback) to drop the gate sessions for that peer. The gate
   gains the one loopback write it has, idempotent and bodyless beyond a hostname. A message that
   then arrives on a closed agreement meets the path that already exists for "no agreement
   matching the message": it is refused at the session layer before the boundary is consulted,
   and the peer re-handshakes, where the normal stages produce the normal outcome. **No new
   outcome and no new stage**: a revoked approval is BLOCKED at `attestation.digest` on the next
   handshake, a changed boundary is whatever Cedar now says. One new receipt, `session.closed`,
   with `reason: boundary.changed | approval.revoked | operator.stopped` and the agreement's
   exchange hash, so a reader of the rail sees why a run stopped half-way.
3. **A PSI run in flight stops with its agreement.** `PsiSessionService` checks the agreement on
   every round today; a closed agreement is a protocol refusal on the next round and `psi.run`
   records `aborted: true`. The partial state of a PSI round reveals nothing beyond what a
   complete one would (`packages/psi/README.md`), so stopping early is safe.
4. **Approvals and revocations on the responder side.** The gate reads the applied trust, not the
   mounted pack: `TrustStore` gains `replace(trust)` and the gate fetches
   `GET /internal/trust/applied` from the node over loopback at start and whenever the node tells
   it the generation moved (the same loopback call as 4.2 carries the generation). Until the first
   successful fetch the gate serves from the mounted pack, which is generation 0 and therefore
   never wider than what was applied — a gate that cannot reach its node fails closed to the
   officer's original list, never open.

### 5. Sessions, agent settings, data sources, organization settings, key rotation

1. **A session is signed state.** `POST /internal/console/sessions` (operator) takes the
   parameters — criteria, attribute classes, which peers to ask, the output kinds requested — and
   the node mints the session id `s-<ulid>`, writes `sessions/<id>.json` signed by the signing key,
   emits `session.started` with the parameters' hash and the operator's subject hash, and runs the
   opening act with them. The id travels to responders in a new `HandshakeHello.sessionId` field
   so every participant files its receipts under the requester's id, which is what `verify --from`
   merges by (ADR-006 item 5). The listing constant `COHORT_SESSION_ID` stays as the id of the
   bootstrap opening act, so the recording flow is unchanged. `POST …/sessions/<id>/stop` closes
   the agreements (4.2) and emits `session.stopped`; re-run is a new session with the same
   parameters. The sessions list stops being one row.
2. **Agent settings.** The model endpoint, its pinned root and approved digest stay a trust
   decision: changing them is an officer change recorded as `settings.applied` with
   `settings.section: model.endpoint`. Sampling (`temperature`, `top_p`, `seed`) is an operator
   change under the same signing rule, `settings.section: model.sampling`. The Router key stays in
   `credentials` and may be replaced through the console (officer); it goes into the sealed state
   and into no receipt. The settings in force at a session are archived into its bundle as
   `settings/<org>.json`, because the determinism claim of `docs/local-agent.md` is about them.
3. **Data sources.** `records-mcp` is a container of the Pod and its URL is in the spec; what the
   console binds is the **dataset**: an operator picks `datasetId` among the datasets the records
   server lists over MCP (`records.listDatasets`, a new tool) and the change is `settings.applied`
   with `settings.section: data.source`. The dataset's attribute classes and its `synthetic` flag
   are attributes of the `Cohort::Dataset` entity in the signed set and so are a boundary change
   (officer, §2). A dataset whose entity the set does not declare cannot be bound, for the same
   reason a proposal cannot name a class the entity set lacks today.
4. **Organization settings.** `displayName`, the officers (a list of subject hashes with display
   names, informational: authority comes from the role claim, not from this list), the identity
   provider (§1.3), and the export schedule. Officer, `settings.applied`.
5. **Key rotation.** `POST /internal/console/keys/rotate` (officer): the node generates a new
   signing key, signs a `key.rotated` record with **both** keys (the old key's signature proves
   the holder of the old key authorized the succession; the new key's signature proves possession),
   retires the old key into `keys.json` and into `identity.json` as `keys.retiredSigning[]`, and
   re-signs nothing: documents signed by the old key stay valid and `verify` resolves a signer by
   `kid` across current and retired keys. Rotation is also what happens automatically when
   generation 0 is re-anchored from a superseded pack (§3.4). The identity and receipt keys stay
   per-process, as ADR-001 and ADR-006 decided.

### 6. Threat model deltas (additions to ADR-008)

| Threat | What holds it | Residual |
|---|---|---|
| **Compromised identity provider** mints an officer token | Every change is a published receipt and a moved meaning hash peers see at the next handshake; the out-of-band officer key can re-anchor the node from a fresh pack (§3.4) and that pack can name a different provider; `trust.identityProvider.evidence` pins the provider's cloud root and approved digest so a replaced Keycloak is refused like a replaced peer | A provider that is compromised but attests correctly can authorize changes until noticed; a four-eyes rule (two officers per apply) is designed as a setting and not built in stage 2 |
| **Stolen officer token** | Tokens never reach browser JavaScript; access tokens live ≤ 5 min (Keycloak realm setting, DevOps); the node requires `auth_time` within 10 min for `officer` writes (step-up: the dashboard re-authenticates with `prompt=login` when older); compare-and-swap on `basePolicyHash` | Five minutes of officer authority after theft from the dashboard server's memory, which is inside the Pod |
| **Replay** of an apply | CAS on the base hash; `jti` of a token is recorded on the record it authorized and a second apply with the same `jti` and the same body is refused as a duplicate; `exp` bounds everything | None material |
| **Role escalation** | Roles come from the token claim at the pointer the signed pack names; the dashboard's rendering is derived from `whoami`; the node refuses a role from a body; the mapping cannot be changed except by an officer change that is itself recorded | An identity-provider administrator can grant the officer role — which is the organization's identity governance, outside this application, and stated as such |
| **Keycloak alongside** (same cloud, separate deployment) | Its evidence is pinned through `trust.identityProvider.evidence` using the same `verifyHostname` path the Router gets (ADR-001 item 6), hardware-bound signer required where the cloud is at the floor; `idp.evidence_digest` goes into every change receipt | Its realm database is state outside the node's sealed claim; backup and restore of it are DevOps's (SUP-1378 point 3), and a restored realm with new keys is a `kid` the node has never seen — refused until the JWKS refresh finds it, which is the correct failure |
| **Host operator rewrites the state volume** | AES-256-GCM under a key that exists only in the sealed Secret; AAD binds path and generation; a tamper is a refused start | A host operator can **delete** the volume: the node then rebuilds generation 0 from the pack and the applied history is lost unless exported — which is what `export` is for, and the ledger published at peers' observation points is evidence that it existed |
| **Deployer who holds both the Secret and the volume** | Can unwrap the signing key offline and sign a set nobody applied | Such a set has no `boundary.applied` chain and `verify` fails it; the forged set still has to be mounted into an attested deployment to be served, and its hash shows at the next handshake. Closed properly only by platform sealing (node-local attestation API, ADR-001 upgrade path); owner CTO, platform roadmap |
| **Dashboard server compromise** | It holds sessions and the client secret, inside the Pod, same perimeter as the node's keys | Equivalent to node compromise, which ADR-008 already treats as "approved code or not" |

Sentences that may not be spoken, added to ADR-008's list: "the officer signed the boundary"
(the node signed it on the officer's authorized request); "hardware-verified officer"; "the
console is attested" (the deployment is attested; the console is a screen on it); "changes take
effect on peers immediately" (at their next handshake).

### 7. Migration of the five deployed organizations, and the listing

1. **Listing version `0.2.0`**, measured on both recording clouds (SUP-1384): the state claim,
   the receipts mount moved onto it, the pack mounted into the dashboard container, the dashboard
   environment for the OIDC callback (`COHORT_CONSOLE_PUBLIC_URL` from the excluded public
   ConfigMap, derived from the board hostname). **No new parameter.** The outputs gain `Console`
   (the board hostname, which now signs in) and `Ledger`. `unauthenticatedSurface` is extended
   with the ledger path.
2. **Packs.** `tools/make-pack.mjs` writes `trust.identityProvider` from the spec and generates
   `credentials.stateKey`; `credentials.oidcClientSecret` comes from the Keycloak deployment's
   secret outputs (SUP-1378). The five packs are re-signed with the demonstration officer keys,
   policy sets unchanged, so generation 0 of each node is the set the recording ran under and the
   meaning hashes on the stand do not move until an officer moves one on camera.
3. **Order per organization**: deploy Keycloak (SUP-1378), read its issuer, client id, secret
   and evidence digest; assemble and sign the pack; `unpublish → reconfigure → publish` the node
   onto `0.2.0` (never `unpublish → publish`, `docs/deploy-your-organization.md`); first start
   bootstraps generation 0 and emits `console.initialised`; sign in as each role and check
   `whoami`. Pharma and Clinic first, labs after, Lab C last and from its own version as before
   (architecture 8).
4. **The pack flow stays.** An organization with no identity provider, or one that wants the
   officer to sign out of band, omits `trust.identityProvider`: the console then shows its
   current read-only behaviour with proposals, exactly as today, and `verify` sees only
   officer-signed sets. Nothing in this record removes a path the recording depends on.

## Alternatives considered

- **Officer's private key in the browser (WebAuthn / local key file) signing the set
  client-side.** Keeps ADR-003's "humans sign" literally, but the key then lives on a laptop, the
  node cannot bind it to anything it attests, and every officer needs a key ceremony. The
  storyboard's claim becomes "a laptop signed". Rejected; the out-of-band key stays as the anchor
  and the emergency path, not the daily path.
- **The IdP as the signer** (Keycloak signs the policy set with a realm key). Then the boundary's
  signer is a general-purpose identity server with an administrator console of its own and no
  deployment evidence anybody approved. Rejected.
- **Identity provider in listing parameters** (as SUP-1379 and SUP-1384 first proposed). A
  second copy of a signed answer, and a role mapping an operator can change on the form without
  an officer. Rejected on ADR-007 item 6's reasoning; the pack carries it, the form does not.
- **Public OIDC client with PKCE only, no client secret.** One credential fewer, but the
  dashboard is a server and can keep a secret, and Keycloak's confidential client is what
  SUP-1378 deploys. PKCE is kept in addition. Rejected as the default; allowed by leaving
  `oidcClientSecret` empty for a provider that has no confidential clients.
- **Mutate the Secret from the Pod** (write the applied pack back as a Kubernetes Secret).
  Needs RBAC the cluster space does not grant, puts a per-organization write into the platform's
  reconcile loop, and the Secret is not a versioned store. Rejected.
- **Applied state in the node's memory only, re-applied by the officer after every restart.**
  Honest about persistence but unusable: a Pod reschedule would silently return the boundary to
  the pack's. Rejected.
- **Unsealed volume** ("the host operator is trusted anyway"). The whole application exists
  because the host operator is not trusted with the inside of the perimeter; a boundary a host
  can rewrite is not a boundary. Rejected.
- **Push changed hashes to peers** (a `policy.changed` A2A message). Adds a message that crosses
  the boundary for a fact the next handshake establishes anyway, and a peer would have to decide
  whether to believe it. Rejected; pull at handshake, which is what both sides evaluate on.
- **Keep sessions open across an apply** ("grandfather" agreements). Then a message could leave
  under a boundary the officer has already tightened. Rejected; apply closes.
- **A new outcome `REVOKED`.** The vocabulary is three decisions and one error, and the Session
  Room is built on it. A closed session is a `session.closed` receipt and the next handshake is a
  normal outcome. Rejected.
- **Publish the officer's tokens in the bundle** so `verify` checks the IdP signature itself.
  Bearer credentials with personal data in a public bundle. Rejected; the hash is published, the
  token is held by the organization.
- **Four-eyes approval in stage 2.** Right for a real deployment; a second officer on camera is
  not what the stage asks. Designed as `settings.approvals.required: 1|2` and deferred.

## Consequences

- `docs/product-surface-contract.md` rule 2 ("a console write cannot change a signed document")
  is superseded for a node whose pack names an identity provider; the proposal endpoints remain
  for a node whose pack does not, and the document says so at the top of that rule.
- New span names in `packages/receipts/src/attributes.ts`: `boundary.applied`, `peers.applied`,
  `settings.applied`, `session.started`, `session.stopped`, `session.closed`, `key.rotated`,
  `console.initialised`, `state.restored`, `set.imported`. New attributes under `actor.*`,
  `idp.*`, `change.*`, and `peer.signing_key_kid`. `verify` steps 3a and 5a (§2.5).
  `identity.json` gains `keys.signing` and `keys.retiredSigning[]`; the schema in
  `packages/schemas/src/handshake.ts` is extended, not replaced, and version stays `'1'` because
  the additions are optional for a node whose pack names no provider.
- `HandshakeHello` gains an optional `sessionId`; a responder that receives none files under its
  configured id as today.
- The chart gains a PVC, moves receipts onto it, mounts the pack into the dashboard container and
  gives it the console URL; `listing/tests/run.sh` gains the state-claim invariant. The listing
  gains no parameter and two outputs. The evidence digest moves once, with version `0.2.0`.
- The pack schema (`packages/schemas/src/policy-set.ts`) gains `trust.identityProvider` (optional)
  and `credentials.stateKey` (required when `identityProvider` is present) and
  `credentials.oidcClientSecret` (optional); `tools/make-pack.mjs` writes them.
- `TrustStore` gains `replace()`; the gate gains `GET /internal/trust/applied` as a reader and
  `POST /internal/sessions/close` as its one loopback write.
- `packages/boundary` gains `boundaryOf(slots)`, the inverse of `boundarySlotsOf`, with a
  round-trip property test: `boundarySlotsOf(boundaryOf(slots)) == slots` and the meaning hash of
  the committed sets is reproduced from their own slots.
- The Developer issues are cut against the contract in the appendix: SUP-1379 (§1, §6 token
  rows), SUP-1380 (§2, §3, §4.1–4.2), SUP-1381 (§4.4, §5 peers), SUP-1382 (§5). SUP-1378
  delivers the realm contract in §1.3's defaults and the evidence facts §6 needs. SUP-1377
  draws the flows in §1.4, §2.6 and the change history. SUP-1384 executes §7. SUP-1386
  documents "who signs what" from §2.4.
- The design is written so that a node without `trust.identityProvider` behaves exactly as `main`
  does today, which is what keeps the recording stand valid while stage 2 is built.

## Open questions

| # | Question | Owner | Needed by |
|---|---|---|---|
| Q16 | Keycloak's evidence on the recording clouds: digest per cloud build, whether its signer is hardware-bound at the floor, and the exact JWKS and issuer URLs for the five realms | DevOps (SUP-1378) | SUP-1379 start |
| Q17 | Realm backup and restore procedure, and whether a restore keeps the realm's signing keys (if not, every node's JWKS cache refresh is the recovery and it must be documented) | DevOps (SUP-1378) | stage 3 |
| Q18 | Storage class and PVC binding behaviour on the recording clouds' cluster spaces (a Pending claim reads as a broken app; the catalog's clinical-documentation chart measured this on another cloud) | DevOps with Developer (SUP-1380) | SUP-1380 start |
| Q19 | The compiler from slots to Cedar: the five committed policy shapes round-trip; whether a set an officer hand-wrote outside those shapes is editable in the console at all (proposal: shown read-only with "edit the files and re-sign", never silently rewritten) | Developer (SUP-1380), Design Engineer (SUP-1377) | SUP-1380 start |
| Q20 | Four-eyes approval as a setting: schema and flow, deferred past stage 2 | CTO | after SUP-1383 |
| Q21 | Platform sealing for the state key (node-local attestation API), which would retire the deployer residual in §6 | CTO, platform roadmap | — |

## Appendix — the contract for the Developer issues

Every document is a Zod schema in `packages/schemas/src/console.ts`, parsed on the way in and
out like the existing ones. Paths are on the node's loopback surface; the gate answers 404 for
all of them (`console-endpoints.e2e.spec.ts` is extended). Authentication: `Authorization:
Bearer <access token>` on every route except the two marked public. Errors: 401 no or invalid
token; 403 `{requiredRole}`; 409 `{currentHash}` on a stale base; 422 with the field on a body
the signed set makes uncheckable (unknown class, unknown output kind, unknown dataset).

| Method and path | Role | Body / document | Record and receipt |
|---|---|---|---|
| `GET /internal/console/identity-provider` | public (loopback) | `identityProviderSchema {issuer, clientId, roleClaim, roles, evidence?}` | — |
| `GET /internal/console/whoami` | any | `whoamiSchema {subjectHash, role, displayName?, authTime, expiresAt}` | — |
| `GET /internal/console/boundary` | viewer | `consoleBoundarySchema` + `generation`, `appliedBy?`, `history[]` | — |
| `POST /internal/console/boundary/apply` | officer | `boundaryApplySchema {slots: BoundaryChangeRequest, basePolicyHash, reason}` → 200 `boundaryAppliedSchema {generation, policyHash, previousHash, receiptSpanId}` | `applied/<g>/`, `boundary.applied` |
| `POST /internal/console/boundary/proposals` | operator | unchanged; kept for a node without a provider | in-memory, as today |
| `GET /internal/console/peers` | viewer | `consolePeersSchema` + `generation` | — |
| `POST /internal/console/peers/inspect` | officer | `{hostname}` → `peerInspectionSchema` — the four checks' verdicts over a pinned channel, the observed digest, the identity document; nothing applied | `handshake.peer.*` spans as for any verification |
| `POST /internal/console/peers/apply` | officer | `peersApplySchema {baseGeneration, add?: PackPeer, approve?: ApprovedDigest, revoke?: {hostname, digest?}, reason}` → `{generation, receiptSpanId}` | `trust/<g>.json`, `peers.applied`; closes sessions on revoke |
| `GET /internal/trust/applied` | gate (loopback) | `appliedTrustSchema {generation, trust, signature}` | — |
| `POST /internal/sessions/close` (gate) | node (loopback) | `{hostname?, exchangeHash?, generation}` | — |
| `GET /internal/console/sessions` | viewer | `sessionListSchema`, many rows | — |
| `POST /internal/console/sessions` | operator | `sessionStartSchema` + `parameters {criteria, attributeClasses, peers[], outputKinds[]}` → `{sessionId}` | `sessions/<id>.json`, `session.started` |
| `POST /internal/console/sessions/<id>/stop` | operator | — | `session.stopped`, `session.closed` per agreement |
| `GET /internal/console/settings` | viewer | `settingsSchema {organization, model, sampling, dataSource, identityProvider, approvals, generation}` | — |
| `POST /internal/console/settings/apply` | officer for `organization`, `model.endpoint`, `identityProvider`; operator for `model.sampling`, `dataSource` | `settingsApplySchema {section, value, baseGeneration, reason}` | `settings/<g>.json`, `settings.applied` |
| `GET /internal/console/data-sources` | operator | `{datasets: [{datasetId, declaredInBoundary, attributeClasses, synthetic}]}` from `records.listDatasets` | — |
| `POST /internal/console/keys/rotate` | officer | `{reason}` → `{kid, previousKid, receiptSpanId}` | `keys.json`, `key.rotated` |
| `GET /internal/console/export?includePrivate=` | officer | archive (`application/zip`) | — |
| `POST /internal/console/import` | officer | archive | `set.imported` |
| `GET /internal/console/ledger` | viewer | `ledgerSchema` — the organization-level receipts with their signatures | — |
| `GET /.well-known/cohort-agent/ledger/` (gate) | public | the same, as a bundle | — |

Dashboard routes: `/auth/login` (redirects to the issuer with PKCE and `state`), `/auth/callback`,
`/auth/logout` (RP-initiated logout at the issuer, then clears the session); every page and
`/api/*` route except `/api/healthz` requires the session cookie and forwards the access token.

Receipt attribute names, fixed here so the copy file and `verify` can be written against them:
`actor.role`, `actor.subject_hash`, `actor.token_hash`, `actor.token_jti`, `actor.auth_time`,
`idp.issuer`, `idp.kid`, `idp.evidence_digest`, `change.reason_hash`, `change.generation`,
`policy.previous_hash`, `settings.section`, `session.parameters_hash`, `session.reason`,
`key.previous_kid`, `peer.signing_key_kid`.
