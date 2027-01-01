# ADR-010: Operator console — OIDC roles, enclave-held signing on authorized requests, durable state, peer visibility, threat model

Status: accepted after review (SUP-1376, stage 1 of SUP-1375): the Developer's, DevOps's and a
parallel CTO pass's reviews on PR #84 are folded in; the Design Engineer reviews the flows it
implies (SUP-1377). Date: 2026-12-31. Amended the same day (SUP-1390): the identity provider as a
chart component was built, reviewed and rejected (Alternatives considered); §3.3 records the
username rather than the e-mail; Q18 carries the storage facts DevOps read on the recording clouds.
Amended again the same day (CTO review of SUP-1378): Q16, Q17 and Q18 carry what was measured on the
`organization-identity` listing and its five deployments; the realm contract as delivered is in Q16.
Amended a third time the same day (CTO review of SUP-1397): Q17 is answered from the measured
dump-and-restore; §3.3 fixes the display name as the username, since the realm maps no name claim;
Q24 records that `acr` does not yet show whether a second factor was used; Q16 carries the 0.1.2
digest once catalog #152 merged. Amended a fourth time the same day, from what SUP-1380 built and
from the CTO's review of it: the three paragraphs below plus the two in-line corrections the review
asked for — §2.1 on how the signing key reaches the sealed state, and §2.5 step 5a on what a chain
record actually is — which together are the only places this record said something the
implementation does not do, or did not say something it does. Amended a fifth time the same day
(SUP-1384, stage 3): §8a's two open items are closed where they were opened — the sidecar reports
its own library version and the node refuses to start when the pack names another, and §8.4's
"in every Pod" becomes true with the `0.2.0` listing, the first that can declare a `guardrails`
image digest. Amended a sixth time the same day, from the migration itself (SUP-1384): §7a records
what executing §7 decided and found, including the sign-in scope that made §1.5's door unopenable on
all five deployments. Amended a seventh time on 2027-01-01 (SUP-1422): §1.3, §2.3, §2.5 and the two
identity-provider rows of §6 said the provider's own Deployment Evidence was checked against the
running provider and it was not — the pinned digest was read and stamped onto every change receipt
— and §6a.1 records the check as built, its cadence, what a receipt now carries, and the residual
that is left — including, from the CTO's review of PR #128, what `verify` compares that number
against, the invariant that pinned evidence implies an observed digest, and why a provider that
answers the evidence path with a 4xx is not an outage. Amended an eighth time the same day
(SUP-1431): the ledger's span store is durable, and the paragraph below records what changed and
why.

**What SUP-1380 settled that §3.8 left open, and what SUP-1431 reversed.** SUP-1380 made the
ledger's `spans/` and `signatures/` **this process's** receipts and emptied the store at start; what
survived a restart was `provenance.json`, the chain of generation records signed by the
*organization signing key*, which is persisted. The reason was ADR-006 item 3: a span is signed by
the receipt key, which exists only in the process that wrote it and which `identity.json` published
for that process alone — a journal kept across restarts would publish spans signed by keys no
document lists, which is a signature nobody can check and therefore worse than an absence. Step 5a
reads `provenance.json`, so nothing the record claims rested on the span store being durable.

What the recording stand then showed (SUP-1417, SUP-1431) is that the absence is not neutral either:
a restarted Pharma served `provenance.json` with the whole chain `g0…g5` beside a
`ledger/spans/pharma.otlp.json` of 26 bytes — an empty OTLP request. A chain of records with no
receipt to go with any of them is the one shape a reader cannot tell apart from a node that invented
its chain, and "every change to this boundary is a receipt" is the claim the ledger exists to
support. So the store now lives on the state claim like the session stores beside it, append-only
across restarts, and what it publishes is what the **organization** has recorded rather than what
this process has. The key a span was signed under still dies with its process, which is why the
keys are published as a history (`keys.retiredReceipt[]`, SUP-1430) for a reader to resolve a
signer against; the storage move did not wait for that, because a span nobody can check yet is
still evidence a reader can hold, hash and check later, where a span that was deleted is gone. The
ledger's `manifest.json` carries `durable` so a reader need not infer which of the two it has: a
deployment whose pack names no identity provider has no claim, no apply and no ledger at all, and
the gate answers `no-ledger` for it rather than serving an empty bundle.

**A session bundle carries every generation its receipts name.** §3.8 says a bundle copies the slice
of the ledger its policy set depends on; what it did not say is that a session which saw an officer
apply a change names **two** meaning hashes in its own receipts, and the bundle is append-only. So
generation 0 stays at `policies/<org>/`, where `verify` has always looked and where a bundle from a
node that applies nothing still is, and every applied generation is a directory of its own beside it
(`policies/<org>/g<N>/`). `verify`'s Cedar step picks the set each decision names by its meaning
hash. Overwriting the set in place would have left half a session's decisions unreplayable; keeping
only the first would have left the other half.

**The sealed envelope defends the slot, not the head of the chain.** §3.2 and §6 said the AAD binds
"path and generation" and read as a replay defence; the generation binds nothing the path does not
already bind, in any slot. It used to bind one thing — a token to the generation it authorized, the
then only slot with no generation in its name — and binding it *there alone* is what let the second
apply of a console session seal over the first one's file and break the private export (SUP-1445);
the pairing is in the path now, and every other slot always carried it in the path or carries a
constant 0. What the envelope does
not stop is **truncation** — removing the newest `applied/<N>.json`, or restoring an older copy of
the volume, leaves a chain that opens and verifies all the way through and starts the node on the
earlier, wider boundary. §3.2 and §6's residual now say so, and detection is named where it
actually is: outside the volume, in the published ledger, in the `policy.hash` peers recorded at
their last handshake, and in the officer's export. ADR-008's rule about sentences that may not be
spoken applies to this record's own prose and to the code's comments (CTO review of SUP-1380).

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
  for CVE-2026-114938, a 768 MiB heap cap under a 2 Gi limit measured in SUP-925). Only the
  **base** of that chart carries over — image, heap cap, CVE flag, probes: its bootstrap works the
  `master` realm with organisation groups and client roles and says "realm roles are deliberately
  not read", and it runs `start-dev`. SUP-1378 writes its own bootstrap (DevOps review of PR #84).
  The catalog also runs `PersistentVolumeClaim`s inside cluster spaces
  (`charts/confidential-clinical-documentation/templates/pvc.yaml`).
- A marketplace `reconfigure` re-renders the listing version the deployment was **created** from
  (`listing/chart/Chart.yaml:11-14`; measured on the router in SUP-409). A new listing version
  reaches a node only as a new deployment, which is a new namespace and therefore a new, empty
  volume. `unpublish` deletes Deployments, Jobs and Pods and leaves PVCs in place.
- A `PersistentVolumeClaim` on these clouds is backed by `rancher/local-path-provisioner`
  (`Super-Protocol/sp-vm`, `src/hauler/files/configs/rke2-airgap.yaml:29`) on the confidential
  VM's state disk, which sp-vm wipes and re-encrypts on every VM boot (`sp-vm/README.md:309`).
  A claim therefore survives a Pod restart and a reschedule inside the VM, not a VM boot.
- The root-pinning tool `policy pin-root` verifies a root's embedded TEE quote with the BUSL-1.1
  WASM that ADR-008 and SUP-1260 confine to `apps/verify`; the `node` image may not import it.
- The gate parses `HandshakeHello` by picking five named fields and ignoring the rest
  (`apps/gate/src/handshake/handshake.controller.ts:40-49`), so a hello with one more field is
  accepted by a `0.1.8` gate and the field is dropped.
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
   `aud` contains the configured client id (Keycloak sets `aud: account` by default, so SUP-1378
   adds an audience mapper; `azp` is accepted instead only when the pack says
   `identityProvider.audienceClaim: "azp"`, for a provider that cannot set an audience), the
   signature verifies against the issuer's JWKS (`jose` `createRemoteJWKSet`, discovered from
   `/.well-known/openid-configuration`, cached and refreshed on an unknown `kid`), and `exp`,
   `nbf` and `iat` are inside a 60-second skew. **Role resolution**: names outside the three
   configured ones are ignored (`realm_access.roles` always carries `default-roles-<realm>`,
   `offline_access`, `uma_authorization`); if several of the three are present the highest wins
   (`officer` > `operator` > `viewer`); if none is present the request is a 403. A request with no
   token is a 401; a token without the role a path needs is a 403 with the required role named.
   The dashboard's role-aware rendering is a convenience derived from
   `GET /internal/console/whoami`, never a control. Officer writes additionally require
   `auth_time` in the **access** token (Keycloak: the `basic` client scope as a default on the
   client, SUP-1378) and the realm is asked to put a second factor on the `officer` role
   (conditional OTP, a realm setting that costs the node nothing); the node records
   `actor.acr` and `actor.amr` when the token carries them, so a receipt says whether a second
   factor was used — not yet on `organization-identity` 0.1.x, where `acr` is `"1"` after an OTP
   sign-in too and no `amr` is emitted (Q24).
3. **The identity provider is signed state, not a form field.** Who may authorize a change to an
   organization's boundary is a trust decision of the same class as which cloud roots are pinned
   and which digests are approved. It therefore lives in the pack's signed `trust` section as
   `trust.identityProvider` — `issuer`, `clientId`, `roleClaim` (a JSON pointer, default
   `/realm_access/roles`), `roles` (the three realm role names, default `officer`, `operator`,
   `viewer`, which is what SUP-1378 creates), optional `evidence` — the provider's own
   deployment, **verified against the running provider before any key is read from it** (§6,
   §6a.1), whose `hostname` must be the issuer's own host because a pin aimed anywhere else says
   nothing about the keys this node reads — and can afterwards be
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
   start with WebCrypto (ES256) — **extractable exactly once**, because unlike the other two it has
   to reach the sealed state: it is exported, sealed, and re-imported non-extractable immediately,
   and the exported JWK is a local that does not outlive the write, so the only private half this
   process holds afterwards is a non-extractable handle (corrected from "non-extractable in memory",
   CTO review of SUP-1380). Published in `identity.json` as
   `keys.signing {kid, jwk}` beside the identity and receipt keys, and so bound to Deployment
   Evidence in exactly the way those two are: served by the attested deployment on the hostname
   whose TLS leaf is in its evidence, observed by a peer over a pinned channel, recorded in that
   peer's signed `handshake.peer.identity` span (`peer.signing_key_kid` is added to the three
   attributes of ADR-006 item 3). It is persisted only wrapped (§3); the private key never
   leaves the process in clear and no endpoint returns it. On a later start it is imported from the
   envelope and not retained in that form either.
2. **Apply = compile, evaluate, sign, record, switch — atomically, in that order.** An officer's
   authorized `POST /internal/console/boundary/apply` carries the **whole slot set** of the
   sentence (`BoundarySlots`, every slot the console shows, not the partial delta
   `BoundaryChangeRequest` the proposal endpoint takes — `boundaryOf` cannot take a delta), the
   `@summary` line for each policy (`summaries`, pre-filled from the set in force and editable by
   the officer, because the summary is the officer's own reading and sits inside the hashed AST;
   the node never authors or rewrites one), the `basePolicyHash` the officer was looking at, and
   a `reason`. **There is no `requestedBy`**: the actor is the token's subject and nothing in a
   body names a person or a role (§1.4). The node compiles the slots to Cedar through the one
   compiler it already has in reverse (`boundarySlotsOf` reads; `boundaryOf(slots, summaries)`
   writes the same five policies with `@id` and the given `@summary` annotations), validates the
   set against the schema with cedar-wasm, computes the meaning hash, refuses if
   `basePolicyHash` is not the hash in force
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
   JWKS key that verified the token), `idp.evidence_digest` when §6 pins one — **the digest the
   provider's own deployment attested to when this node last read its key set**, not the digest the
   signed document declares (§6a.1) — and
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
     from a set the officer key signed to this one. **Each record is a document signed by the
     organization signing key** — not a span — whose `previousHash` is the preceding record's
     `policyHash`, and each record's `actor.*` attributes are present. `verify` reads
     `provenance.json` and nothing else for this: a span is signed by the receipt key, which exists
     only in the process that wrote it, so the chain a reader years later checks has to rest on the
     key that is persisted (the fourth amendment above). A record names the receipt it was emitted
     as in `receiptSpanId`, and since SUP-1431 that id resolves in the published ledger **across
     restarts**: the ledger store is on the claim and a start appends to it, so the console's "This
     change is receipt `<span id>`" is a link a reader can still follow after the process that
     wrote it has ended. The line is
     `boundary <hash>: applied through the console by an officer, authorized by <issuer>
     (identity attested by the identity provider, not by hardware); signed inside deployment
     <digest>`. A set signed by the signing key with no chain is FAILED; a chain whose origin the
     anchor's pack does not sign is FAILED; a chain that is present but whose identity provider
     evidence is not pinned prints `identity provider: not attested` in the "not proven" section.
     Where the chain **does** name a provider digest, `verify` compares it with the pin the trust
     section in force carries for the identity provider and passes **only on equality** — a record
     that names another version, or one the section pins nothing for, is "not proven" with both
     numbers in the line and is not FAILED, because a record written before 0.2.2 carries the
     digest the settings *declared* rather than one the node observed and an officer may have moved
     the pin since (§6a.1). Both chains say this sentence through one function
     (`apps/verify/src/verify/steps/identity-provider.ts`), because the first version of it said
     the sentence in two places and compared nothing in either.
   - **The signer announced on the wire follows the set in force.** `callerPolicySigner` in the
     hello (`outbound-handshake.service.ts:347`), `policy.signer` in every passport
     (`passport.service.ts:232`) and `policy.signer_kid` on `policy.loaded` all read
     `config.officer.kid` today. After an apply they read the kid of the key that signed the set
     in force — the officer kid for generation 0, the signing kid afterwards — and `verify`'s
     Cedar step (`steps/cedar.ts:126-129`), which fails on a signer mismatch, accepts the anchor's
     officer kid or a signing kid that `identity/<org>.json` lists.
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

1. **A PersistentVolumeClaim `<fullname>-state`, mounted as the volume `state` at
   `/var/lib/cohort/state`**, `ReadWriteOnce`, 1 Gi, the same object in every deployment, so it
   moves the digest once per listing version, not per organization. The receipt store moves onto
   the same claim (`/var/lib/cohort/state/receipts`) and stops being an `emptyDir`, because a
   change receipt that did not survive the restart after it would be a receipt of nothing. The
   `Recreate` strategy and `fsGroup: 1000` already in the chart are what a `ReadWriteOnce` claim
   on a root-owned volume needs. **What the claim survives**: a Pod restart, a reschedule inside
   the VM, and `unpublish → reconfigure → publish`. **What it does not survive**: a listing
   version move, which is a new deployment and a new namespace, and a boot of the confidential
   VM, whose state disk the platform wipes (Context). Durability across those two is the export
   of §3.7, taken before a version move and on a schedule (§5.4), and the published ledger, which
   peers observed. The size cannot be changed after creation (a PVC whose `requests.storage`
   changes fails the apply), so 1 Gi is permanent for the version and the listing's
   `resources.min.storage` stays at least twice the claim so it binds. **Growth**: generations
   and the ledger are kilobytes per change and stay append-only; session bundles are the bulk,
   and the node keeps the newest 200 sessions or 90 days, whichever is more, pruning older
   bundles after the ledger has recorded their manifest hash (`bundle.pruned`). **Measured
   (SUP-1380):** the merged bundle of the five-organization arc the `verify` suite produces — the
   whole storyboard, one PSI run and a cohort result included — is **1.05 MB over 140 files**, of
   which 549 kB is `spans/`, 99 kB is `signatures/` and 83 kB is the five archived policy sets. That
   is the merged bundle of all five; **one node's own part is roughly a fifth of it, about 210 kB
   per session**. 200 sessions is therefore some 40 MB of a 1 Gi claim, and a generation and its
   ledger record are kilobytes. Measured over a merged local run rather than on the stand, where the
   figures are the same code over the same documents; SUP-1384 confirms it from a deployment.
2. **Everything on the claim is sealed.** The platform delivers a Secret only into the TEE; a
   volume is outside it and a host operator can read and rewrite it. The pack's unsigned
   `credentials` sibling therefore gains `stateKey`, 32 random bytes the officer's tooling
   generates (`tools/make-pack.mjs`), and the node writes the state as AES-256-GCM envelopes
   keyed by `HKDF(stateKey, "cohort-agent/state/v1")`, with **the file's own path** as additional
   authenticated data so an envelope cannot be moved into another slot. The generation number is in
   the AAD beside it and is load-bearing in no slot at all. It used to be in one — the private token
   stores were `private/tokens/<jti>.json` and the AAD was what bound a token to the generation it
   authorized — and that made the AAD the only thing *distinguishing* two generations one token
   authorized: a console session spends one token on every apply of its five minutes, the second
   write sealed over the first one's file, and the export of the earlier generation could not open
   what it found there and answered 500 (corrected from the implementation, SUP-1445). A pairing a
   store exists to record belongs in the **name**, where a second entry is a second file, so the
   stores are now `private/tokens/<N>/<jti>.json` and `private/trust-tokens/<N>/<jti>.json`. In every
   other slot the generation is already in the path (`applied/<N>.json`,
   `superseded/<stamp>/<N>.json`) or is a constant 0 (`keys.json`, `private/actors.json`), and there
   it buys nothing — kept against a future layout that reuses a slot across generations, which the
   implementation says rather than implies. What the envelope does **not** stop is truncation — see §6, where it is a stated
   residual rather than a closed threat (corrected from the implementation, SUP-1380). A node that
   finds a claim it cannot open with its `stateKey` refuses to start — the same no-degraded-mode
   rule as a bad pack signature. The receipts under `receipts/` are already
   signed and are stored in clear, as they are published.
3. **What the state holds** (`state/v1/`): `keys.json` — the signing key wrapped (CryptoKey
   exported as JWK inside the envelope, re-imported non-extractable at start) and the retired
   signing public keys with their retirement records; `applied/<generation>/` — the policy set
   directory in force at that generation, with its manifest, signature and the `boundary.applied`
   record; `trust/<generation>.json` — the applied peers and approved digests, signed by the
   signing key, with the `peers.applied` record; `settings/<generation>.json` — organization and
   agent settings, signed; `sessions/<session-id>.json` — the parameters each console-started
   session ran with, signed; `private/actors.json` — the mapping from `actor.subject_hash` to
   the `preferred_username`, which is also the display name the console shows (the realm maps
   no `name`, `given_name` or `family_name` into any token, SUP-1397), for the console's own
   history screen only — the access token carries the username and no e-mail: the realm maps the
   e-mail into the ID token and userinfo alone (SUP-1397's realm contract), and the node records
   only what it verified;
   `private/tokens/<generation>/<jti>.json` and `private/trust-tokens/<generation>/<jti>.json` — the
   tokens that authorized changes, one entry per token-and-generation pairing because one token
   authorizes every change of a console session (SUP-1445), for the organization's auditor. Generations are monotonic and append-only; nothing is ever deleted.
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
   path that discards applied state. **Amended by SUP-1428**: "a different origin set" includes a
   different **signed entity store**. The comparison was the meaning hash and the officer kid only,
   so a pack re-signed with a corrected `entities.json` was not a superseded anchor and reached no
   engine on a node with durable state — the five stand nodes each needed one no-op apply to pick
   theirs up. A change to the entities the officer still signs is now a new origin; derived agents
   are not in that file and never re-anchor anything (ADR-003, amendment item 6).

   **Amended by SUP-1458.** The archived chain is archived **and published beside the live one**.
   "The only path that discards applied state" was read as a licence to publish nothing about it,
   and it is not one: the receipts the node took under the superseded chain stay published, and a
   session store is append-only and outlives a re-anchoring — the opening act every node re-opens at
   start-up is such a store on every deployment. Through `0.2.5` that store held the officer-signed
   section of the lifetime it was opened in beside a chain beginning at the new pack's generation 0,
   and since SUP-1452 `verify` compares the two, so the node's own opening act became unverifiable
   the moment a rollout's second pass landed — ten failures over five nodes, not one signature
   reached, and a verdict that read like a forgery over a bookkeeping gap. So
   `trust-provenance.json` now carries every chain this deployment has run under, each with the
   section of each of its generations and the officer key that anchored it, newest last, with the
   `supersededAt` of the start that observed the re-signing — the same honesty rule as `retiredAt`
   in §5 item 5. Nothing is re-signed, nothing is dropped, and the list grows once per re-signing
   and is not capped. A chain the claim will not open, or whose links or signatures do not hold,
   stops the start exactly as the live one does: it is a document this node publishes and vouches
   for. The boundary chain has the identical gap after a policy-set re-signing and no rollout
   touches it, so it stays latent and is filed as SUP-1459.
5. **The evidence digest does not change with content.** The claim, its name and its mount are
   in the spec; its contents are not. `listing/tests/run.sh` gains the invariant "the state claim
   is the same object in both golden renders".
6. **Restart and rollback.** A restart that finds the claim re-loads the newest generation and
   emits `policy.loaded` with its hash, as today. A start that finds an empty claim — first
   start, a version move, a VM boot — rebuilds generation 0 from the pack and says so
   (`console.initialised` with `state.found: false`); the officer then imports the last export
   (§3.7) to recover the applied history. Rollback is `apply` with the slots of a previous
   generation: a new generation whose meaning hash equals an older one, a new receipt; history is
   never rewound.
7. **Export and import.** `GET /internal/console/export` (officer) returns one archive: every
   generation's signed documents, `keys.json` public halves, the ledger receipts, `provenance.json`,
   and — only with `?includePrivate=true` — the private store. `POST /internal/console/import`
   (officer) accepts an archive whose generation 0 is signed by **the officer key of the pack
   this node runs with** — the anchor is the officer, not a signing-key id — verifies every
   signature and every link of the chain, adopts the archive's signing keys as **retired** keys of
   this node (they are exported sealed under `stateKey`, so only a deployment holding the same
   pack can open them), and applies the archive's newest generation as a new generation here with
   a `set.imported` record naming the source deployment and its last generation. Documents signed
   by the adopted keys keep verifying, `identity.json` lists them as retired, and the officer's
   applied boundary, peers and history come back after a version move or a VM boot. An archive
   whose origin another officer signed is refused: changing officers is a re-signed pack (§3.4),
   not an import.
8. **The ledger is published.** Organization-level receipts — `policy.loaded`,
   `console.initialised`, `boundary.applied`, `peers.applied`, `settings.applied`, `key.rotated`,
   `state.restored`, `set.imported` — are filed in a ledger store **beside** the session stores,
   not under the receipts root: the receipts index at `/.well-known/cohort-agent/receipts/` keeps
   listing sessions only, newest first by `startedAt`, so `discoverSession` in
   `apps/verify/src/verify/fetch.ts:188-207`, which takes the first entry, resolves the newest
   session and never a ledger. The ledger is served like a session bundle at
   `/.well-known/cohort-agent/ledger/` (`manifest.json`, `spans/`, `signatures/`, `identity/`),
   unauthenticated, because "every change is a receipt" is a claim a peer must be able to check.
   They carry hashes, opaque subject hashes, roles and timestamps, and nothing a person is
   identified by. A session bundle copies the slice of the ledger its policy set depends on into
   `policies/<org>/provenance.json`, so a bundle stays self-contained. The store is on the claim
   with the session stores and is append-only across restarts, and `manifest.json` says so in
   `durable` (SUP-1431, and the eighth amendment above).

#### 3a. Amendments from the implementation (SUP-1404, 2026-12-31)

Eight things §3.7 and the appendix decided needed changing or pinning down. Recorded here rather
than edited into §3.7, so a reader can see which were design and which were found by building it.
Items 7 and 8 came out of the CTO's review of #112.

1. **The archive is one JSON document, not `application/zip`.** The appendix says zip. Everything in
   an archive is already JSON whose signatures are checked over canonical text, so a container would
   be a wrapper around documents that are their own evidence — and no zip library is a dependency of
   this repository, so it would be a new one inside an image whose digest is attested. The deciding
   argument is the import: it parses officer-supplied bytes **inside the enclave**, and `JSON.parse`
   behind a Zod schema is a surface this repository already reasons about where an archive extractor
   is not. Policy-set files travel base64 inside it, exactly as `applied/<g>.json` already stores
   them.

2. **The signing keys travel as public halves only, and the archive is not sealed.** §3.7 says
   "`keys.json` public halves" and then, in a parenthesis, that the keys are "exported sealed under
   `stateKey`, so only a deployment holding the same pack can open them". The first is what is built
   and the parenthesis is dropped, for two reasons. A retired key verifies what it signed and signs
   nothing ever again, so the private half has no use on the far side of an import and would be
   signing material in a file an officer downloads — the schema refuses a JWK carrying a `d`. And
   sealing the archive would put decryption *before* the officer check, so an archive another
   officer signed would fail to open rather than be refused with its reason, which is the one answer
   §3.7 promises. What the unsealed archive costs is stated rather than hidden: an export carrying
   the private store is a file of bearer credentials, and the officer who downloads it is
   responsible for where it lands.

3. **The private store needs a fresh authentication; the published half does not.** An export
   authorizes nothing, so the route carries no step-up. `?includePrivate=true` is a different act —
   it hands over the access tokens that authorized every change — and it needs the ten-minute
   `auth_time` an officer write needs. It cannot be on the route, for the reason a settings
   section's role cannot: a route decorator cannot see a query parameter. The refusal is the shape
   the guard produces, so a caller cannot tell which half of the node refused. The flag is read
   strictly — `true` or `1` — because "present at all" is the reading that hands somebody a token
   file on `?includePrivate=false`.

   **And an archive this deployment cannot assemble is an answer too.** Every part of an export is a
   read of the claim — which §6 says in so many words a host operator can truncate and rewrite — and
   each of those reads used to reach the route as Nest's own `500 Internal server error`: no status,
   no field, nothing. That is what an officer of Laboratory A was given while one envelope of its
   private token store would not open (SUP-1445), and it is why the cause took a diagnosis rather than
   a reading. The route now answers `archive-failed` with the part of the assembly that failed —
   `ledger`, `generations`, `trust`, `private` or `archive` — and a sentence naming what is still
   there: where the private store is the part that failed, the published archive is unaffected and is
   the half that carries the durability, so that is the next step and the answer says so. The cause
   itself stays in the node's log and is never served: it names sealed paths, and a schema failure
   over the private store quotes the value it refused — a display name, or an access token (SUP-1449).

   The code stays 500, because the failure is this deployment's and not the request's; a 500 is not a
   reason to answer nothing. The relay keeps it as the node's own status rather than folding it into
   `unavailable`, which would say the opposite of all three facts: that the node was never heard from,
   that something may have landed, and that the next step is a re-read.

4. **The node's JSON body limit is a decision, not a default.** Express allows 100 kB, which is
   ample for every console write there has ever been and **smaller than an archive**: the Clinic's
   own, after four generations, is 118 kB. A node that answered 413 to its own export would be a
   node whose recovery path works until the first organization uses it. 16 MB, bounded because an
   unbounded body on a route that parses inside the enclave is an allocation a caller sizes.

   **And the node's limit is only half of the bound.** The ingress in front of the dashboard has one
   of its own, and the nginx controller's defaults — 1 MB of body, 60 s of answer — are both below
   this route: Laboratory A's archive crossed the first after six applied generations and was refused
   in front of the node, with an HTML page the console has no schema for and no `set.imported` span
   on the ledger, because the request never arrived (SUP-1446). The chart therefore pins
   `proxy-body-size` to the node's own figure — the two have to refuse the same archive, so raising
   either is raising both — and the proxy timeouts above `IMPORT_TIMEOUT_MS`, since an ingress that
   gave up first would answer 504 over an import that did land. Both annotations are in the evidence:
   how large an archive a deployment accepts is this listing version's answer, not a per-deployment
   one. What remains unfixed by any figure is that an archive grows without bound, which is an upload
   that is not one JSON body in one request and is not this change.

   The console's half of it is that **a refusal that is not the node's JSON is its own answer.** Every
   route of this surface answers `Response.json`, so an HTML body came from a hop in front of the
   node: a 413 from any of them is `too-large`, whose panel says nothing was parsed and offers no
   re-read, and any other non-JSON refusal keeps the lost-answer panel with the status code printed on
   it. The browser's writes also carry a ceiling of their own, above the relay's, because a request
   that never answers was the one failure this screen could not draw — the officer who reported
   SUP-1446 saw a screen that simply sat there.

5. **An import re-signs the trust section and does not re-sign the set.** The boundary set crosses
   verbatim, under the source deployment's `signerKid`, because a set this node signed is a set this
   node applied and an import is the one change where that is not what happened — adopting the key as
   retired is what keeps it verifying, at that start and at every later one. The trust section is
   re-signed by the key in force, because it is a value this node applies rather than a document an
   officer signed, and carrying the source's signature would be carrying one the next start resolves
   to a retired key for no gain. The settings are re-stamped at the new generation for a third
   reason: `settings/<g>.json` is looked up by the document's own `generation`, so carrying the
   source's number across would file it in a slot this claim may already hold.

6. **An officer can have signed the set of a generation above 0, so the key a stored set is
   verified against is decided by the `kid` its record names and not by the generation number.**
   An import writes the archive's newest set verbatim, and a deployment that configured itself and
   never edited its boundary — settings, peers, a rotation — has generation 0's own set as the
   newest set there is. Importing that lands an officer-signed set at generation N > 0. A selector
   keyed on `generation === 0`, which is what both the claim's loader and the import's verification
   had, then resolved the officer's `kid` through the *signing* keys, which it is not one of: the
   import answered 200 and **the next start refused the claim it had just recovered**, which is the
   no-degraded-mode rule firing on state that was in fact sound. Deciding on the `kid` is not a
   weakening — `verifyPolicySet` holds the signature's own JWS header to the key id it is given and
   verifies against that key's public half, so naming the officer admits only a set the officer
   really signed, and the record carrying the `kid` is itself signed by this node's signing key.
   Generation 0 stays a separate arm on the **import** path, because it is what produces the
   `officer` refusal: an archive whose origin another officer signed is owed that answer rather
   than "a key the archive does not list". Found by review, not by the suite, whose source always
   applied a boundary at generation 1; the settings-only source is a case of its own now.

7. **The two appends an import makes are not one transaction, and the officer is told so in
   words.** A failure between the boundary append and the trust append leaves the boundary chain
   imported and the trust chain where it was. Both chains are valid in that state and the node
   starts on it; what is wrong is that they disagree about what was recovered, and a retry takes a
   *second* boundary generation with the same meaning hash — which is what a rollback already is
   (§3.6) and which history never rewinds. There is no rollback to offer, because undoing an append
   would mean deleting a generation and nothing in this design deletes one. So the half-state is an
   `error` log naming both generations rather than a silent inconsistency, and an archive's
   `source` is held to the chains it carries so the record cannot name a generation the archive
   does not have.

8. **The scheduled export writes to the claim, and that is not durability.** §5.4's schedule writes
   onto the very volume a version move and a VM boot wipe. What the schedule buys is therefore that
   a *current* archive exists at the moment an officer needs one, rather than depending on somebody
   having remembered to take one before a planned move; the officer still downloads it. Saying so is
   the honest shape of the setting — a sink outside the claim would need a service for the node to
   push to, and sharing state through anything but the claim and the published ledger is not a thing
   this architecture does. The claim keeps the newest two archives, because an archive is the one
   thing on a permanent 1 Gi volume that grows with the chain *and* is written on a timer.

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
   revokes a hostname or a digest, the node drops that peer's entries and lists the closed
   sessions in the applied-trust document the gate **pulls** (§4.4) — the gate has no loopback
   surface to write to: it binds `0.0.0.0` as the Ingress target (`apps/gate/src/main.ts:13`),
   so any route on it is public, and a close endpoint there would be a primitive for dropping
   another peer's sessions. A message that then arrives on a closed agreement meets the path that
   already exists for "no agreement matching the message": it is refused at the session layer
   before the boundary is consulted, and the peer re-handshakes, where the normal stages produce
   the normal outcome. **The requester's own run in flight is closed by the egress gateway**:
   `evaluateEgress` reads the admitted session's scope, not the live engine, so the gateway gains
   one check before any message leaves — the admitted session's `policyHash` must equal the
   engine's hash in force — and a mismatch is a refused `egress.message` receipt with
   `refusal: boundary.changed`, which is what stops a requester's run that was admitted under
   the old set. **No new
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
   `GET /internal/trust/applied` from the node over loopback — the direction the gate already
   calls in (`NodeClient`) — on every hello and on every `/a2a` request, cached for one second
   and revalidated by the document's `generation`. The document carries the applied trust, its
   signature, the generation, and the sessions closed since the previous generation (peer
   hostnames and exchange hashes), so the gate drops those sessions on its next read; nothing is
   pushed to the gate and the gate gains no new route. Until the first successful fetch the gate
   serves from the mounted pack, which is generation 0 and therefore never wider than what was
   applied; if the node is unreachable the gate keeps the last document it read for at most the
   gate session lifetime and then refuses — a gate that cannot reach its node fails closed to
   the officer's original list, never open.

#### 4a. Amendments from the implementation (SUP-1381, 2026-12-31; item 11 SUP-1452 and item 12 SUP-1458, 2027-01-01)

Twelve things §4.4 and the appendix decided needed changing or pinning down. They are recorded
here rather than edited into §4, so that a reader can see which of them were design and which were
found by building it.

1. **The applied trust is its own chain, not more rows in the boundary's.** §3.3 names
   `trust/<generation>.json` beside `applied/<generation>/` and the appendix gives `peers/apply` a
   `baseGeneration` of its own, which only works if the two chains number independently — and they
   must, because they are checked against different documents. A boundary record links to the one
   before it by `policyHash`; a trust record links by the hash of the canonical form of the trust
   section. `verify` step 5a walks `provenance.json` link by link over policy hashes, so a trust
   record in that file would be a link it cannot follow. The ledger therefore publishes
   `trust-provenance.json` beside `provenance.json`, `GET /internal/console/ledger` carries
   `trustRecords` and `trustGeneration` beside `records` and `generation`, and the two generations
   move independently.
2. **Generation 0 of the trust chain is the pack's section with the officer's own signature on
   it.** The node re-signs nothing it did not change, so generation 0 of this chain is checkable
   against the officer key alone — which is what lets `verify` anchor an applied section without
   trusting any key the node publishes.
3. **A revoked peer keeps its entry, and the section says it was revoked.** `PackTrust` gains
   `revoked: string[]`, which only an applied generation ever carries. Without it, a peer left with
   no approved digest meets the verifier's pre-check "the pack approves no digest for this peer",
   which is an `ERROR` about a misconfigured deployment (ADR-001 item 5) — and §4.2 fixes a revoke
   as **BLOCKED at `attestation.digest`**. With it the verification runs to the digest stage and
   refuses there, so the span carries the version that was turned away and the rail shows what
   happened. "This organization revoked this peer" and "nobody filled this pack in" are two facts,
   and the section is what tells them apart.
4. **An inspection is its own entry point, and takes an optional cloud.** `POST
   …/peers/inspect` reports the digest verdict instead of enforcing it, because the ordinary
   verification stops at the digest stage and never fetches `identity.json` — which is exactly the
   state a host running an unapproved version is in. It is a method of its own
   (`PeerVerifier.inspect`) rather than a flag on `verifyPeer`, because a boolean that turned the
   digest check into an observation would be one boolean away from admitting a peer nobody
   approved; its answer is an `InspectedPeer` and no handshake path accepts that type. The body
   takes an optional `cloud` and `cloudBuild`, used **only** where the trust in force does not
   already name the host as a peer: a host that is not yet a peer has no entry to read them from,
   and they decide which pinned root the evidence is checked against. For an approved peer the
   entry's own cloud wins over anything the body asks for. The four check ids are the Session
   Room's (`evidence`, `chain`, `digest`, `boundary`) and `boundary` is always `pending`.
5. **`add` travels with an `approve`, and a peer added without one is an ERROR rather than a
   BLOCKED.** A peer with no approved version is not a revoked peer — nobody withdrew anything — so
   its first handshake meets the pre-check "the pack approves no digest for this peer", which is an
   ERROR about a misconfigured deployment (ADR-001 item 5). That is the right answer for a list
   somebody half-filled, and it is why the console sends `add` and `approve` in one request: one
   apply, one generation, one receipt, and a peer that is either askable or absent. SUP-1389's flow
   is written against that, and `peersApplySchema` says so where the fields are.
6. **Only a revoke publishes a closure to the gate, and it publishes a hostname-wide one every
   time.** The per-agreement entries let the gate drop exactly the session an agreement was being
   driven from; the hostname-wide entry is what makes the revoke complete, because the gate can
   hold a session this node has no agreement for — item 7 below is that a boundary change leaves
   the gate's sessions standing, so a peer that re-handshook across one holds a session with an
   agreement and a session without. Naming only the agreements would leave the second at the door
   for up to a session lifetime (corrected from the implementation, CTO review of SUP-1381).
7. **It is a revoke and not a boundary change that tells the gate.** §4.2's sentence about listing the closed
   sessions in the document the gate pulls is the `peers.applied` clause, and the clause before it
   is the boundary's: a boundary change drops the node's agreements and leaves the gate's session
   standing, because a message that then arrives meets the path that already exists for "no
   agreement matching the message" and the peer re-handshakes. A revoked peer must not reach the
   node at all, which is why that one cause is told to the gate. `closedAgreementSchema` keeps all
   three `session.closed` reasons in its enum because the two lists are one vocabulary.
8. **A revoke closes every agreement with that peer, whichever version each was admitted under.**
   An agreement records the caller's evidence digest so the `session.closed` receipt can name the
   version, but the closure is not decided by it: sparing an agreement admitted under a version the
   revoke did not name would leave a live agreement resting on an approval the organization has
   withdrawn. A re-handshake costs one round trip.
9. **`session.closed` is a session receipt, not a ledger record.** §4.2 says "a reader of the rail
   sees why a run stopped half-way", and the rail is the Session Room's receipt stream; §3.8
   enumerates the organization-level records the ledger carries and `session.closed` is not among
   them. SUP-1380 emitted it into the ledger; both paths now emit it into the session stream.
10. **`verify` holds an applied trust section to the rule of step 5a.** A session bundle archives
   `trust/<org>.applied-trust-g<N>.json` beside the officer-signed section — one file per
   generation, because the bundle is append-only and a session that saw an apply names two. The
   loader takes the highest generation, checks that the section canonicalises to the hash its chain
   records, that each record verifies with a signing key `identity/<org>.json` publishes, that the
   chain is unbroken, that every generation above 0 names an actor, and that the origin is the
   section the bundle's own officer signed — and only then builds the store the digest step reads.
   A section with no chain is FAILED, not "not proven", for the reason an applied policy set with
   no chain is. Without this a digest approved through the console would have made every bundle of
   that session unverifiable, which §4.4 did not state and the implementation had to.
11. **The generation in force is a node-level document, and the chain travels with it**
   (SUP-1452, found by QA on the `0.2.4` re-test). Item 10 is about a bundle that *carries* an
   applied section; through `0.2.4` the node wrote those sections into the bootstrap bundle alone,
   so a session a hello or the console opened **after** an apply carried only the officer pack's
   section. Such a session is admitted and refused by the generation in force, and `verify` over
   its bundle checked the exchange against the pack — which reads a peer admitted under generation
   N whose digest the pack does not name as `digest.not-approved` over a node that acted
   correctly, and a peer generation N revoked as clean. So both writes go through the session
   registry, like the identity document and every applied policy set: into every store that is
   open and replayed into every store opened afterwards. And the chain travels beside them as
   `trust/<org>.provenance.json` — the ledger's `trust-provenance.json` of item 1, per
   organization — because it is what says a generation was in force **at all**: without it a
   bundle the section was left out of is indistinguishable from a bundle of a deployment that
   applied nothing. Where the chain names a generation whose section is not in the bundle,
   `verify` reports a missing part and the verdict is INCOMPLETE — and that organization decides
   nothing else in the run: the per-peer digest check of step 2, the entity-set rebuild of step 5
   and the model-endpoint check of step 9 are none of them taken against the list that is still
   there, because it is not the list the node used and every answer it gives would be untrue (a
   peer admitted under the missing generation failed as a tampered bundle, a peer it revoked
   passed as approved, a Router an imported section approved reported as one the pack declares
   nowhere — `set.imported` appends another deployment's whole trust section, §3.7, so the
   endpoint and the Router's digest are both things a generation can move). A chain that is
   broken, re-anchored or missing behind a section that *is* in the bundle still FAILS, as item 10
   says. A bundle with no chain at all is read exactly as before, which is what keeps every
   recording made before this version valid.

12. **A session is judged against the generation in force when it ran, across a re-signed pack
   too** (SUP-1458, found on the live `0.2.5` stand). Item 11 established the rule for a session
   that saw an apply; a session whose store outlives a **re-signing** of the pack ran under two
   chains, and nothing lined them up. The node now publishes the whole history (§3.4 as amended),
   and three things follow for `verify`. First, the bundle's officer-signed section is matched
   against the generation 0 of **any** chain the node has published, not against the chain in force
   alone — a bundle whose section anchors none of them is still a FAIL, and a broken link inside any
   chain is still a FAIL. What keeps a published history from being a node agreeing with itself is
   the repository, and it has to be asked about **every** chain: each one is anchored at an officer
   key the node publishes beside it, and a chain checked against the very key it came with proves
   nothing, while its sections reach `approvedEver`, the peers and roots a step reads, and the
   generations a digest decision is resolved over. So step 2 holds each epoch's officer to the
   officer the anchor publishes for that organization, exactly as it holds the bundle's own section
   (corrected from the implementation, CTO review of #158). On a deployment that re-signs with the
   same officer — every rollout — all the epochs share one key and this says nothing new. Second, a generation is resolved **by its `trustHash`** and not by its
   number: each chain restarts at 0, so `trust/<org>.applied-trust-g1.json` of two lifetimes is one
   name over two documents and the append-only store keeps the first — which is why the sections
   travel inside the chain document, the one file that can be complete for such a store. Those
   files stay and are still held to what item 10 holds them to, because a file of an append-only
   bundle that contradicts the chain it names is tampering whichever lifetime it belongs to; a
   recording made before this version reads exactly as it did. Third, the per-peer digest check of
   step 2 is taken against the generations in force while the evidence could have been presented,
   and `approvedEver` and the peers and roots a step may read widen to every generation of every
   chain — a peer admitted, or a root pinned, under the earlier
   pack is not a peer the later one failed to list. SUP-1452's `incomplete` semantics are
   unchanged: a generation the session ran under whose section is reachable nowhere is a gap
   reported as such, never a forgery verdict and never a pass. A **span** and not an instant,
   because the two ends of that comparison are two clocks: the evidence's `issuedAt` is the checked
   node's, written when its producer minted the bundle, and a generation's `at` is the admitting
   organization's, written when its officer applied. Neither converts to the other, and `issuedAt`
   alone is up to the producer's re-signing interval older than the moment the peer saw it — around
   a re-signed pack that is enough to pick the chain the node had already left. The span is
   `issuedAt` to `issuedAt + 5 min`, the age at which a deployment's own verifier refuses an
   evidence bundle (`pin-root.ts`, `maxBundleAge`): nothing was ever admitted on evidence staler
   than that, so nothing outside the span can have been the list in force for the exchange. It is
   bounded, which is what makes it narrower than "approved at some point in this deployment's
   history" — an approval the organization had already withdrawn when the evidence was minted, and
   one it only made later, are both outside it. The residual is stated rather than hidden: the
   resolution trusts the node's own signed `at`, which is the trust the chain already places in it,
   and what catches a back-dated record is the ledger its peers observed over time.

Two further corrections, both outside §4, were forced by writing the suite:

- **The admitted-caller envelope now knows about the signing key.** `identityDocumentSchema` is
  strict and did not declare `keys.signing` or `keys.retiredSigning`, which §2.1 added to
  `identity.json`. The gate carries the caller's document inside that envelope, so **every**
  handshake whose caller holds a signing key was refused with an `ERROR` at the responder's
  pre-check. No suite had a console-enabled organization call *out* until this one.
- **One source for who the peers are.** `NodeConfig.peers` was a copy of the pack's list taken at
  start-up; it became a lie the moment an officer could approve or revoke at runtime. Every reader
  goes through `TrustStore.peers`, which is the section in force.

#### 4b. Amendment from the implementation (SUP-1412, 2026-12-31)

**The boundary an agreement was reached under is a pair, not the meaning hash.** §4.2 says the node
drops every `AdmittedExchangeStore` entry "whose `policyHash` is not the new hash". That is one
half of a fact. The officer's sentence compiles into the policies *and* into `entities.json`, and
the `classes` slot lands only in the second — so an apply that narrows the attribute catalogue
moves the entity store and leaves the meaning hash exactly where it was (SUP-1408's suite asserts
that about the same apply, for the archive). Keyed on the meaning hash the closure saw equal hashes
on both sides and closed nothing: an exchange admitted under three classes stayed in force after
the officer took one out, a later message on that session was answered out of an agreement the
boundary in force would refuse, and the preview screen's "this would close N agreements" showed 0 —
true in the code and false in the meaning.

An agreement therefore records both hashes, taken from the one `BoundaryEvaluation` that permitted
it, and an apply closes the agreements whose **pair** differs from the pair in force. The
alternative of keying on the applied generation number is simpler and closes agreements on an apply
that changed nothing material — a summary edit moves the meaning hash and nothing a peer proposed
depends on it — so the pair is what decides. The `session.closed` receipt a boundary change writes
names `entities.previous_hash` and `entities.hash` beside the policy pair, because for a
classes-only apply the policy pair is one hash written twice and a reader of the rail would have no
fact on the record for why the agreement stopped existing.

### 5. Sessions, agent settings, data sources, organization settings, key rotation

1. **A session is signed state.** `POST /internal/console/sessions` (operator) takes the
   parameters — criteria, attribute classes, which peers to ask, the output kinds requested — and
   the node mints the session id `s-<ulid>`, writes `sessions/<id>.json` signed by the signing key,
   emits `session.started` with the parameters' hash and the operator's subject hash, and runs the
   opening act with them. The id travels to responders in a new optional
   `HandshakeHello.requesterSessionId` field — named apart from the gate-minted `sessionId` that
   `handshakeDecisionSchema` already carries — so every participant files its receipts under the
   requester's id, which is what `verify --from` merges by (ADR-006 item 5). The responder
   validates it against `^s-[0-9A-HJKMNP-TV-Z]{26}$`, records it on the gate session together
   with the caller's hostname, and refuses an id already in use for another caller. **One
   consequence of that rule, until Q23 binds the id:** a session in which the requester asks a
   laboratory *directly* and a second organization delegates to that same laboratory under the same
   id has the second caller BLOCKED at `pre-check` on that laboratory's gate, because a responder
   holding one id for one caller is what keeps two peers' receipts out of one session. No brief in
   this application does that — the sponsor asks the Clinic and the Clinic delegates — and the
   binding is what lets a responder tell the two callers apart (SUP-1403). It is
   caller-chosen by design and travels inside the pinned TLS channel, but it is **outside** the
   `HandshakeProve` JWS, whose binding covers `{nonce, calleeHost, callerHost, exchangeHash}`.
   Adding it to the binding changes the proof for every `0.1.8` responder, so that is a
   protocol bump to be made once all five organizations run `0.2.0` (Q23). `verify --from` keeps
   the no-argument form for the newest session and takes `--session <id>` for an older one; the
   console's verify reader always passes the id. The listing constant `COHORT_SESSION_ID` stays
   as the id of the bootstrap opening act, so the recording flow is unchanged. `POST
   …/sessions/<id>/stop` closes
   the agreements (4.2) and emits `session.stopped`; re-run is a new session with the same
   parameters. **A stop closes the session's boundary**: after `session.stopped` nothing *new* is
   admitted or sent under it — a run still going asks no further peer, a caller that names the id in
   a later hello is refused and re-handshakes into a session of its own, no agreement is recorded
   under it and no result crosses. A step **already running** finishes its receipts there: an agent
   half-way through a corpus keeps writing `agent.tool.call` and `agent.conclusion` through the
   exchange it was bound to, and a PSI party finishes its round. That is deliberate — a receipt is
   evidence of something that happened, and dropping the tail of a run would leave a bundle whose
   spans stop mid-step with nothing saying why. Cancelling interior work in flight is a separate
   decision nobody has needed yet. The session this deployment falls back to (`COHORT_SESSION_ID`)
   cannot be stopped, because everything unbound keeps filing into it. The sessions list stops being
   one row.

   **Amended by SUP-1438.** The ids are on the claim and nowhere else. `COHORT_RECEIPTS_DIR` is
   `<state.mountPath>/receipts`, so every store this node has opened outlives the Pod — but only
   `COHORT_SESSION_ID` was re-opened from configuration, and through `0.2.2` a restart left every
   other session's receipts on the volume and published nowhere: `verify --from` over the five
   recording hosts then assembled a console-started session out of the hosts that had not
   restarted, with the restarted host's handshake documents and archived evidence missing, and
   reported NOT VERIFIED. So a start scans the receipts root, re-opens every store it finds and
   replays that store's journal into the session's projection. Everything the node takes back is
   taken from the spans themselves, because they are the only record of a session that outlived the
   process: whether the session reached an agreement — which is what decides it may be published,
   on the same terms a live session earns — the hash of the parameters an operator started it with,
   the stop an operator recorded, and when it started, which is what keeps the index's
   newest-session-first order stable across a restart. A store a peer opened and never agreed
   anything on is still not advertised and still fetchable by name, and a session an operator
   stopped is still stopped.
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

   **Amended by SUP-1430.** Staying per-process is not the same as leaving no trace. The session
   store of §3 is on a claim and outlives the Pod, so a store holds the spans, the handshake proofs
   and the passports of every process that ever wrote into it — and a document publishing one
   identity key and one receipt key left all but the newest lifetime's unverifiable (340 of the 357
   failures SUP-1417 measured on the recording stand). At the first start after a process ends, the
   **public** halves it published are therefore kept on the sealed claim — beside `keys.json`, in
   `process-keys.json` — and published as `keys.retiredIdentity[]` and `keys.retiredReceipt[]`,
   each entry carrying the `kid`, the public JWK, the `instance` that served it and the `retiredAt`
   of the start that observed the succession — two fields more than a `keys.retiredSigning[]` entry,
   which stays the `{kid, jwk}` pair it has always been. A signing key is not per process, so it has
   no instance to name, and moving its published shape would move the bytes of every document a peer
   has already observed. What the three lists do share is the rule over them: nothing is re-signed,
   nothing is invalidated, and `verify` resolves a signer by `kid` across the key in force and
   these. Private halves are never kept, so the keys are still per process in the only sense that
   matters — what a retired key can do is verify what it signed. A deployment with no claim keeps no
   history and publishes neither list.

#### 5a. Amendment from the implementation (SUP-1425, 2027-01-01)

**The declaration is the whole of the apply's rule, and the data-source screen may apply no other
— and MCP is not the only reader a dataset has.** Item 3 above says what cannot be bound: a dataset
whose `Cohort::Dataset` the signed set does not declare. The screen added a second rule of its own
— a declared dataset the records server does not list drew no *Choose this dataset* — and the two
together are a state a console cannot leave. On Laboratory A an operator bound `clinic-records`,
the one dataset its records server lists, and no screen the console draws could bind `lab-a-assays`
back; the node accepted that same apply from a hand-written request, so the binding the deployment
shipped with was recoverable only by somebody who can call the route. A console stricter than its
enforcement point is a console with unreachable states, so the screen now offers the bind on every
declared row and states the consequence on the row where there is one.

The second half is why that row existed at all. A laboratory's dataset is a **pseudonymous
identifier set**, read by the PSI party inside the perimeter, which `records-mcp` correctly never
lists because it serves notes (SUP-1246) — so *declared, not served* was the screen's verdict on
all three laboratories' own correct shipped binding. `GET /internal/console/data-sources` therefore
reports both readers: `noteCount` for what the records server holds, and `identifierCount` for the
set `node` itself loaded, on the dataset the pack's own pointer names and on no other row — the node
knows the size of nobody else's, and the size alone is public in every candidate PSI protocol
(architecture 5.4). A row with neither reader is the only one that is *Declared, not served*, and
it still binds.

### 6. Threat model deltas (additions to ADR-008)

| Threat | What holds it | Residual |
|---|---|---|
| **Compromised identity provider** mints an officer token | Every change is a published receipt and a moved meaning hash peers see at the next handshake; the out-of-band officer key can re-anchor the node from a fresh pack (§3.4) and that pack can name a different provider; where `trust.identityProvider.evidence` pins the provider's cloud root and approved digest, the node verifies the provider's own Deployment Evidence on a pinned channel **before it reads a key from it and on every later read of its key set** (§6a.1), so a replaced Keycloak is refused like a replaced peer and no token it signs is accepted | A provider that is compromised but attests correctly can authorize changes until noticed; the check is of the **deployment** and not of the socket the keys then arrive on (§6a.1); a provider whose evidence nobody pinned is not checked at all, which the console says and `verify` prints; a four-eyes rule (two officers per apply) is designed as a setting and not built in stage 2 |
| **Stolen officer token** | Tokens never reach browser JavaScript; access tokens live ≤ 5 min (Keycloak realm setting, DevOps); the node requires `auth_time` within 10 min for `officer` writes (step-up: the dashboard re-authenticates with `prompt=login` when older); compare-and-swap on `baseGeneration`, the generation the screen was drawn from (§6a) | Five minutes of officer authority after theft from the dashboard server's memory, which is inside the Pod |
| **Replay** of an apply | CAS on the base generation; `jti` of a token is recorded on the record it authorized and a second apply with the same `jti` whose (meaning hash, entity set hash) pair is already the pair in force is refused as a duplicate — the pair and not the meaning hash alone, so a second narrowing of the catalogue is a change and not a retry (§6a); `exp` bounds everything | None material |
| **Role escalation** | Roles come from the token claim at the pointer the signed pack names; the dashboard's rendering is derived from `whoami`; the node refuses a role from a body; the mapping cannot be changed except by an officer change that is itself recorded | An identity-provider administrator can grant the officer role — which is the organization's identity governance, outside this application, and stated as such |
| **Keycloak alongside** (same cloud, separate deployment) | Its evidence is **verified** through `trust.identityProvider.evidence` on the same `verifyHostname` path the Router gets (ADR-001 item 6) — `PeerVerifier.verifyIdentityProvider`, the same pinned leaf, the same pinned root, the same digest comparison — before the node reads its discovery document or its key set, and again on every key-set fetch (§6a.1); the hardware-bound signer requirement is waived for it, as it is for the Router, because the `organization-identity` listing sits at the platform's floor on these clouds (Q16); `idp.evidence_digest` on every change receipt is the digest **observed** on that pass. The provider must run in production mode (`start`, not `start-dev`) with `KC_HOSTNAME` fixed, or `iss` follows the request's Host header and the node's exact-issuer check breaks; its evidence must show that build. Access tokens ≤ 5 min, `auth_time` in the access token, an audience mapper, the three roles kept out of `default-roles-<realm>`, conditional OTP on `officer` — all SUP-1378 | Its realm database (PostgreSQL, a component of the same listing and so inside the same evidence) is state outside the node's sealed claim and sits on a volume with the same VM-boot caveat; backup is a database dump, never a partial realm export, which does not carry the realm's signing keys — a rebuilt realm is a `kid` the node has never seen, refused until the JWKS refresh finds it, which is the correct failure (Q17) |
| **Host operator rewrites the state volume** | AES-256-GCM under a key that exists only in the sealed Secret; the AAD binds the file's own path, so an envelope cannot be moved into another slot; a tamper is a refused start | Two, both stated rather than closed. **Deletion**: a host operator can delete the volume and the platform itself wipes it on a VM boot — the node rebuilds generation 0 from the pack and says so, and the applied history is lost unless exported, which is what `export` and the scheduled export are for. **Truncation**: a host operator can remove the newest `applied/<N>.json`, or restore an older copy of the volume, and the node finds a contiguous chain 0..N-1 in which every envelope opens and every signature and link verifies — so it starts on the earlier, **wider** boundary. Nothing on the claim records where the head is in a way the node can check, and without a trusted monotonic counter outside the volume nothing in this design can; detection is therefore **external** — the published ledger, the `policy.hash` each peer recorded in its own signed span at the last handshake, and the officer's export. Closed properly only by platform sealing (ADR-001 upgrade path), the same item the deployer residual below waits on |
| **Phished officer password** | Conditional OTP on the `officer` role (realm setting, `organization-identity` 0.1.2), `actor.acr` / `actor.amr` in the receipt when the token carries them; a change authorized without a second factor becomes visible as such in the history once the realm maps levels of authentication — on 0.1.2 `acr` is `"1"` after an OTP sign-in too (Q24) | None beyond what the organization's identity governance accepts |
| **Deployer who holds both the Secret and the volume** | Can unwrap the signing key offline and sign a set nobody applied | Such a set has no `boundary.applied` chain and `verify` fails it; the forged set still has to be mounted into an attested deployment to be served, and its hash shows at the next handshake. Closed properly only by platform sealing (node-local attestation API, ADR-001 upgrade path); owner CTO, platform roadmap |
| **Dashboard server compromise** | It holds sessions and the client secret, inside the Pod, same perimeter as the node's keys | Equivalent to node compromise, which ADR-008 already treats as "approved code or not" |

Sentences that may not be spoken, added to ADR-008's list: "the officer signed the boundary"
(the node signed it on the officer's authorized request); "hardware-verified officer"; "the
console is attested" (the deployment is attested; the console is a screen on it); "changes take
effect on peers immediately" (at their next handshake).

#### 6a.1. The identity provider's own deployment, as built (SUP-1422, 2027-01-01)

**What this record and the Settings screen said, and what the release did.** Both rows above and
§1.3 described `trust.identityProvider.evidence` as a pin the node holds the running provider to,
and the console's Settings screen said it in so many words: *"The provider runs in its own
deployment with proof of its own, pinned like a peer's. A replaced one is refused the way a
replaced peer is."* Through 0.2.1 (`893a232`) nothing checked it. `TokenValidator` verified tokens
against the issuer's JWKS over a plain `fetch` of `<issuer>/.well-known/openid-configuration`;
nothing read the provider's `/.well-known/swarm-evidence`, and `verifyHostname` had no caller in
`apps/node` at all. The pinned digest was **read and stamped**: every change receipt carried
`idp.evidence_digest` copied out of the signed document. A Keycloak replaced by one serving the
same issuer and a readable key set was accepted — and its changes were receipted with the approved
digest, which is the one thing the receipt then got wrong.

**The check, as built.** `PeerVerifier.verifyIdentityProvider` runs the platform half of a peer
verification against the provider's host: a `PinnedChannel` to the leaf it serves, the Deployment
Evidence fetched on that very channel, `verifyHostname` against the cloud root the officer pinned,
and the observed digest compared with the one this organization approved for it. Three things make
it not a peer verification, and each is stated where it is coded: no identity document is asked for
(`identity.json` is this application's and the provider does not run this application, so the answer
is a `VerifiedEndpoint`); the hardware-bound signer requirement is waived, as for the Router and for
the same measured reason (Q16); and its approved digest is the caller's rather than an
`approvedDigests` entry, because the provider is a field of the signed settings document that an
officer may move (§5.4) — so the pin in force is the settings' and the pack's is generation 0, the
same split `verifyModelEndpoint` already keeps. No verdict is cached and the channel is dropped
before each pass: the caller asks at the moment it is about to read the provider's keys.

**The cadence.** The validator attests before the first read of the provider — discovery included —
and **again, freshly, in front of every key-set fetch `jose` makes**, which is the first read, the
refresh for a `kid` the cache does not hold, and the re-read once the cache has aged. The refresh is
exactly where a rebuilt or replaced realm appears (Q17), so that one is never answered from the
memo. Between fetches the observation stands for `PROVIDER_ATTESTATION_MAX_AGE_MS` — ten minutes,
the number an officer's authentication is fresh for, because it answers the same question: how old
an observation may a change be authorized on. A moved pin drops the observation the way a moved
issuer drops the key set (`TokenValidator.reconfigure`).

**The refusal.** `provider-unattested`, its own member of `TOKEN_REFUSALS`, answered as a 503 with
`{"status":"identity-provider-unattested"}` and drawn as its own sign-in screen. Kept apart from
`provider-unreachable` because the two are answered by different people: an outage is waited out,
and a deployment nobody approved is either approved or taken down. A host whose evidence could not
be read at all stays `provider-unreachable` — the `ENVIRONMENT_REASONS` split the handshake already
draws.

**The pin has to be the issuer's own host.** `identityProviderSchema` refuses an `evidence.hostname`
that is not the host of `issuer`. A pin aimed elsewhere would have the node attesting one deployment
and reading keys from another, while the screen said a replaced provider was refused.

**What a receipt carries.** `idp.evidence_digest` is the digest **observed** on the pass in front of
the key read that verified the token, carried on `ConsoleActor` and read from there by every receipt
site. It is no longer derivable from the settings, which is the point: a receipt states what the
node saw.

**Pinned evidence implies an observed digest, or there is no actor.** Two paths could have produced
a token accepted with a pin in force and no observation behind it — a process built with no attestor
at all, and a memo cleared by a concurrent request whose own attestation was refused — and both
would have published a receipt with no `idp.evidence_digest` while the screen said a replaced
provider is refused. The first is now `provider-unattested` in `#attested`; the second is checked
where the actor is assembled, so the invariant holds by construction rather than by reasoning about
the window. The cost is at most one retry; the cost of the alternative is a published receipt that
states a deployment nobody looked at.

**A provider that answers and publishes nothing is not an outage.** `evidence.fetch` is an
`ENVIRONMENT_REASONS` member, which is right for a **peer**: a cluster space that has just been
published serves a 404 at the evidence path for a moment and the handshake asks again (SUP-1281).
For the provider it is wrong in the one direction that matters — a Keycloak replaced by a deployment
that is not on the platform at all answers 404 forever, and under the peer's rule every operator of
the organization was told to wait for an outage that was not one. So a **4xx** at the provider's
evidence path is `provider-unattested` and a 5xx stays the environment. The decision is taken on
`AttestationRefused.status`, which the refusal now carries, and never on its prose; the handshake
path does not read it and peers keep the SUP-1281 behaviour exactly.

**What `verify` says about an older receipt.** Every record written before 0.2.2 carries the digest
the settings *declared* — that is what the node stamped — so on a bundle that spans the upgrade the
line reads "not attested" with both numbers rather than as a pass, and that is the honest answer: the
number is there and nothing observed it. It is not a FAILED bundle, for the same reason a moved pin
is not.

**Residual, written down rather than rounded up.** The node reads discovery and the key set with
`jose`'s own `fetch` to the same host and **not** over the pinned channel, so the claim is "the
deployment at the issuer's host attested to the approved digest when its keys were last read" and
not "these key bytes came off the attested channel". Closing it means routing the JWKS fetch through
the `PinnedChannel`, which is a change to how the provider is reached and not to what is checked;
it is open and nothing on screen claims it. The ten-minute standing observation is the second
residual and is bounded by construction. A provider whose evidence nobody pinned is not checked at
all — the console says so on the screen and `verify` prints `identity provider: not attested`
beside every change it authorized.

#### 6a. Amendment from the implementation (SUP-1414, 2026-12-31)

**The set in force is identified by the generation and not by the meaning hash — and so are both of
the guards on an apply above.** The compare-and-swap of §2.2 compared the `basePolicyHash` the screen
was drawn against with the hash in force, and the replay guard called a request a retry when the
newest record carried the same `policyHash` and the same `jti`. Both read the meaning hash as the
identity of the set in force, and §4b is the reason it is not one: the `classes` slot compiles into
`entities.json` alone, so an apply that narrows the attribute catalogue lands a generation whose
meaning hash equals the one before it.

Two things followed, both of them silent. An officer whose screen was drawn before somebody else's
classes-only apply **passed** the compare-and-swap — the base they named and the set in force meant
the same thing — and the generation their apply then produced was compiled from slots still carrying
the old catalogue, so the narrowing was reverted without a word to either of them. And an officer who
narrowed the catalogue twice inside one token's five minutes had the second narrowing answered as a
retry of the first: nothing was written, the answer named the earlier generation as a success with
`closed: 0`, and the class they had just taken out was still in the set.

The apply and the preview therefore carry **`baseGeneration`** — the generation of the applied state
the screen was drawn from, which is the number that screen already shows — and the compare-and-swap
is keyed on it, in `BoundaryApplyService.preview` and in `OrganizationStateService.append` alike. A
`StaleBoundary` names the generation in force with the hash beside it, because for exactly these
refusals the hash in force *is* the hash the stale screen was drawn on and the number is the only
thing the screen can re-read against. It is also the counter the settings and the peers applies
already compare against (§3.3), so the three applies of this console take one kind of base rather
than two.

The replay guard compares the **pair** — the meaning hash and the entity set's hash — against the
pair in force, because a retry of a classes-only apply produces the pair its own first attempt put in
force and a second narrowing does not. The pair there and not the generation: a client retrying an
apply names the base its first attempt was drawn on, which has moved precisely *because* that attempt
succeeded, so the base is what a retry and a stale screen have in common and the pair is what tells
them apart.

The generation rather than the pair for the compare-and-swap is the one place these two guards
disagree, and it is a trade stated rather than hidden: keyed on the pair, a boundary draft would
survive somebody else's settings change; keyed on the generation it is refused, exactly as §3.3
already refuses a settings screen drawn before a boundary apply. One counter for the whole
organization is what the officer's screen shows and what every other apply on this console compares
against, and a draft refused because the deployment moved underneath it is the conservative half of
that choice.

### 7. Migration of the five deployed organizations, and the listing

1. **Listing version `0.2.0`**, measured on both recording clouds (SUP-1384): the state claim,
   the receipts mount moved onto it, the pack mounted into the dashboard container, the dashboard
   environment for the OIDC callback (`COHORT_CONSOLE_PUBLIC_URL` from the excluded public
   ConfigMap, derived from the board hostname), and the guardrails container (§8). **No new
   parameter.** The outputs gain `Console` (the board hostname, which now signs in) and `Ledger`.
   `unauthenticatedSurface` is extended with the ledger path. The measurement is the README's
   two-deployment comparison plus "the claim is `Bound` within the bring-up" (Q18). Lab C gets a
   `0.2.0`-based patched version with its own digest, seeded in the same order as before.
2. **Packs, twice.** `tools/make-pack.mjs` writes `trust.identityProvider` from the spec and
   generates `credentials.stateKey`; `credentials.oidcClientSecret` comes from the Keycloak
   deployment's secret outputs (SUP-1378). The five packs are re-signed with the demonstration
   officer keys, policy sets unchanged, so generation 0 of each node is the set the recording ran
   under and the meaning hashes on the stand do not move until an officer moves one on camera.
   The first re-signing approves **both** the `0.1.8` and the `0.2.0` digest for every peer, so a
   migrated node is not BLOCKED at `attestation.digest` by a peer still on `0.1.8`; a second
   re-signing after the last migration drops `0.1.8`.
3. **Order per organization.** A reconfigure cannot move a deployment to a new listing version
   (Context), so the move is: deploy Keycloak (SUP-1378) and read its issuer, client id, secret
   and evidence digest; assemble and sign the pack with both digests; **delete the `0.1.8`
   deployment and create a `0.2.0` deployment on the same node and board hostnames** (both are
   immutable and pinned by peers' packs); poll the hostnames until the TXT verification passes
   and publish; the first start finds an empty claim, bootstraps generation 0 and emits
   `console.initialised`; sign in as each role and check `whoami`. Two Pod bring-ups of downtime
   per organization. Pharma and Clinic first, labs after, Lab C last and from its own version
   (architecture 8). After all five are on `0.2.0`, re-sign the packs without `0.1.8`. Any
   reconfigure *within* `0.2.0` afterwards is `unpublish → reconfigure → publish` and keeps the
   claim (never `unpublish → publish`, `docs/deploy-your-organization.md`).
3a. **Console-started sessions only after all five have moved.** A `0.1.8` gate accepts a hello
   with `sessionId` and drops the field (Context), so the responder files under its configured
   id and the merged bundle is missing that node's part. Not a refusal, but an incomplete bundle;
   the bootstrap opening act under the listing constant works throughout.
4. **The pack flow stays.** An organization with no identity provider, or one that wants the
   officer to sign out of band, omits `trust.identityProvider`: the console then shows its
   current read-only behaviour with proposals, exactly as today, and `verify` sees only
   officer-signed sets. Nothing in this record removes a path the recording depends on.

#### 7a. As executed (SUP-1384, 2026-12-31)

The migration above was carried out, and four things in it were decided or found
rather than planned.

1. **A reconfigure cannot pass the version, so §7 item 3's "delete and create" is
   literal.** `POST …/deployments` takes `cloudId`, `appName` and `parameters` and
   no version: a deployment is always created from the listing's **current**
   version. So the order of the five is forced by which version is current, which
   is also §7's own order — the honest `0.2.0` was current, Pharma, the Clinic and
   Laboratories A and B moved; `0.2.0-labc.1` was then made current with
   `POST …/versions/<id>/publish`, Laboratory C moved, and the honest version was
   published back. `0.2.0-labc.1` had already been published by the measurement,
   so **seeding it again left the version alone and rewrote the card anyway**,
   which is SUP-1328's trap exactly: the current version was read back after the
   last seed and restored by id, and the card reads `Cohort Agent` at `0.2.0`.
2. **The sealed chain survives a re-key, if the state key travels with it.** The
   second re-signing — the one that drops the 0.1.8 digest — went through
   `unpublish → reconfigure → publish`, which keeps the claim and replaces the pack
   Secret. Each spec named the organization's existing `credentials.stateKey`; a
   generated one would have been an envelope the node cannot open and therefore a
   node that refuses to start. After it, every chain still begins at the
   generation-0 record written at the first start. §3.1's durability claim is
   witnessed by that, and by nothing weaker.
3. **`PersistentVolumeClaim` is not collected into the evidence snapshot.** The
   platform collects ten kinds here and the claim is not among them, as `Job` is
   not. What is attested is the Deployment's volume and mount; the claim's size and
   StorageClass are not. §3.1 said "the claim, its name and its mount are in the Pod
   spec and therefore in the digest" — the name and the mount are, the object is
   not, and the difference matters to nothing the record claims, because the sealed
   state is defended by the envelope and by the published chain and never by the
   claim's manifest (§3.2, §6).
4. **§1.5's door was a door nobody could open.** `/auth/login` asked for
   `scope=openid profile`; `organization-identity` 0.1.2 removes `profile` from the
   client's scopes so that §3.3 holds, and a scope a client may neither default to
   nor request is an `invalid_scope` refusal of the whole authorization request —
   not a sign-in without a name, a console nobody can sign in to. All five answered
   it. The console asks for `openid` alone now, which costs nothing: the one claim
   it reads about a person is `preferred_username`, mapped at the client level for
   this reason. The committed e2e realm was a 0.1.1 export and still carried
   `profile`, which is why the suite passed while the product could not sign in; it
   now carries 0.1.2's two changes and fails on the old scope.
5. **Listing `0.2.1` carries that fix, and the door opens.** A dashboard image is a
   new digest and `0.2.0` is published, so the fix is a version: `0.2.1` pinned to
   `670ef3d`, re-measured on both clouds at `6bb70cdf…` over the same 10 resources
   and 12,069 bytes, the five organizations moved again, and **fifteen sign-ins** —
   officer, operator and viewer on each of the five, in a real browser against each
   organization's own realm, with the role read back from the node's `/api/whoami`
   rather than off the screen. Every officer enrolled a second factor at the first
   sign-in, which is §1's conditional OTP arriving as a required action and the
   first time that path has been walked outside a container. `0.2.1` is the first
   version of this product on which §1.4's roles are an observed fact.
6. **`guardrails` is byte-reproducible and `0.2.1` is where that became visible.**
   Its image content is a function of `apps/guardrails/` and a base image pinned by
   digest and of nothing else, so the same manifest comes back from every branch tip
   that rebuilds it — one registry manifest with eight build-provenance
   attestations, the trunk's and the Lab C branch's among them. So `0.2.1` moved four
   of five references rather than five, and its honest and demonstration renders
   differ in four rather than five. Nothing in §8 claimed this; it is worth recording
   because it is the one image here for which "the same software built again" produces
   the same number, and the four Node images are not.

### 8. NeMo Guardrails inside the perimeter

Added for Denis's request of 2026-12-31 (SUP-1375 comment of 09:11): the CEO's standards table
names NeMo Guardrails for "LLM behaviour and tool calls", and it is the one row with no library
behind it today. The typed guardrail of `docs/local-agent.md` section 7 stays; this adds the
library beside it.

1. **Shape: a Python sidecar in the node Pod, rails only, the model call stays in the node.**
   NeMo Guardrails is Python and has no Node binding; a binding would be a stub that pretends.
   The sidecar `guardrails` runs `nemoguardrails server` bound to `127.0.0.1`, with no container
   port and no Service, like `records-mcp`. The node's `RouterModelClient` sends each completion
   request to the sidecar; the sidecar runs the **input rails**, calls its LLM through a custom
   provider that points back at the node's loopback `POST /internal/model/complete`, which makes
   the real call over the pinned channel to the Confidential Router exactly as today, and then runs
   the **output rails** before answering. The pinned channel, the evidence check and the waiver
   of ADR-001 item 6 are untouched because the only thing that reaches the Router is still the
   node. A sidecar that is unreachable or that times out is an ERROR of the model step, never a
   conclusion.
2. **Config is signed.** The rails configuration (`config.yml`, `*.co`, prompts) ships inside the
   pack under `guardrails/`, mounted read-only into the sidecar from the same Secret as the policy
   set, and `trust.model.guardrails {version, configHash}` carries the library version pinned in
   the image and the SHA-256 over the canonical config directory. The node refuses to start when
   the mounted config does not hash to the signed value, as it refuses a policy set whose files do
   not match the manifest; changing the rails is an officer change (`settings.applied`,
   `settings.section: model.guardrails`) that replaces the directory in the sealed state and
   re-signs the hash. The same compile-sign-record-switch order as §2.2.
3. **Receipts.** `agent.model.call` gains `guardrails.config_hash`, `guardrails.version`,
   `guardrails.input_rails` and `guardrails.output_rails` (the ids of the rails that fired, from
   the sidecar's response, never text), and `guardrails.outcome: passed | blocked | altered`. A
   `blocked` completion is a model step that returned no completion, and the agent handles it as
   it handles a refused note today. The settings archived into a session bundle (§5.2) include the
   guardrails hash, so `verify` can state which rails a conclusion was reached under.
4. **A deployment without `trust.model`** — the laboratories — has no model and gets no sidecar
   behaviour; the container is present in every Pod so the digest is one per version, and inert
   where the pack names no model, as `records-mcp` is where the pack names no dataset.
5. **Wording.** The chip is `NeMo Guardrails` on the model call. The UI may say "input and output
   rails ran under configuration `<hash12>`"; it may not say the rails make the model safe or
   that they bound what a sequence of answers reveals (ADR-008).

#### 8a. Amendments from the implementation (SUP-1394, 2026-12-31)

Six things decided above turned out to need changing or pinning down. They are recorded here
rather than edited into §8, so that a reader can see which of them were design and which were
found by building it.

1. **A third Secret, not the policy set's.** §8.2 said the rails configuration would be mounted
   "from the same Secret as the policy set". It cannot be: a Kubernetes Secret key may not contain
   `/`, so one Secret holding both sets mounts them in one flat directory — the node's policy
   loader would refuse a `config.yml` it does not expect and the sidecar would read `.cedar` files
   as rails. Mounting one Secret at two paths needs an `items` list, which would put a
   per-organization key list into the Pod spec and therefore into the evidence digest, which is
   what `secret-organization.yaml` exists to avoid. The pack carries a `guardrails` sibling beside
   `policies`, the chart renders it into `<release>-guardrails`, and the hash the officer signs is
   over the directory either way.
2. **The hash covers every file, not a list of extensions.** NeMo Guardrails loads a `config.py`
   of custom actions out of the configuration directory. A hash over `config.yml`, `*.co` and
   `prompts.yml` would have left executable code out of what the officer signed and in what the
   sidecar runs. The canonical form is every name in the directory that is not the Secret volume's
   own bookkeeping (`..data`, `..<timestamp>`) and that resolves to a regular file — the same
   mechanism SUP-1298 found in the policy set, in the other direction.
3. **`trust.model.guardrails` is optional beside a model.** A pack that declares a model and no
   rails is a deployment that runs none, and the node reports exactly that: the guardrails facts
   are `null`, the chip and the standards-table row do not appear, and `verify` prints "its model
   calls name no rails configuration" rather than passing in silence. Requiring it would have made
   the one check that says so the thing somebody edits to get a node up.
4. **The sidecar runs in `passthrough` mode.** Without it the rails engine rewrites the prompt —
   the first run of this against a real container sent NeMo's own "Below is a conversation between
   a helpful AI assistant…" wrapper to the relay instead of the agent's extraction prompt, which
   would have broken the extraction and every prompt hash. In passthrough the agent's messages
   reach the Router byte for byte, and the rails run around the call rather than inside it.
5. **The outcome is read from the library's log, and `altered` from what the node saw.** A rail
   that stops a generation answers HTTP 200 with the configuration's refusal sentence, so only
   `activated_rails[].stop` tells a refusal from a completion; an answer with no log is an error of
   the model step, never a conclusion. `altered` is decided from what the node saw on **both** sides
   of the pass, and not from the log: on the answer, by comparing it with the texts the relay
   actually handed over; on the prompt, by whether any relay call during the pass carried exactly
   the messages the node built. The second half is the one a configuration change could reach
   quietly — a configuration without `passthrough`, or an input rail that edits rather than stops,
   asks the model something the agent did not ask and the answer comes back intact, which without
   the check reads as `passed` with a prompt hash nobody asked for (CTO pre-review, 2026-12-31).
   "Any call" rather than "the only call", because an LLM-backed rail asks its judge question first
   and the real question second. Neither half reads the log's `executed_actions` — those carry the
   text of everything the rails looked at, and the node reads three fields per rail
   (`type`, `name`, `stop`) and nothing else.
6. **Two things the library does that a confidential deployment must not.** NeMo Guardrails 0.25.0
   reports adoption events and a heartbeat to `events.telemetry.data.nvidia.com` unless opted out;
   both documented opt-outs are set in the image, in `main.py` and in the Pod spec. And its server
   constructs every rails engine with `verbose=True`, which prints each prompt and completion to
   stdout — in this application, clinical note text in the cluster's logs. Every `nemoguardrails`
   logger is capped at WARNING before the first configuration loads, which drops those records
   before any handler sees them.

§8.2's other half — changing the rails as an officer `settings.applied` with
`settings.section: model.guardrails` — is **not** in this change and belongs to SUP-1382, which
builds `POST /internal/console/settings/apply` and the durable state a section write lands in. Until
it exists, the rails change the way the policy set changes today: a new pack, signed and redeployed.

**The declared-versus-observed gap is closed (SUP-1384).** SUP-1394 left one open on purpose: the
node held the pack to the rails **configuration hash** and refused to start when the mounted
directory differed, but the **library version** in every `agent.model.call` receipt was the one the
pack declares, not one the node read from the container — so a pack left naming an older release
recorded a version the image does not run. The sidecar now answers `GET /internal/version` with the
release `importlib.metadata` reports for the installed distribution, in both modes (a laboratory's
inert container runs the same image and says so), and `GuardrailsService.onModuleInit` asks for it
and refuses to start when the pack names another. The version in a receipt is therefore an
observation.

Three things about that check are decisions rather than mechanics:

- **It waits.** The two containers start together and the sidecar's own start-up was measured at 4 s
  at the 250m the listing gives it and 22 s at a tenth of that (Q22), so the node polls to a deadline
  (`COHORT_GUARDRAILS_START_TIMEOUT_MS`, 120 s) rather than reading once. Reading once would make the
  check a race the node loses on every cold Pod.
- **A silent sidecar also stops the node**, which is the coupling SUP-1394 declined to add and this
  change accepts. The reason it is acceptable is narrower than it looks: the check runs only where
  the pack **signs rails**, and such a pack admits no model call that skipped them — §8.1's "an
  unreachable sidecar is an ERROR of the model step" is about a sidecar that has answered and then
  stopped, not about one that was never there. A pack that signs no rails asks the container nothing.
- **It reads the version and not the configuration.** The sidecar is still the half of the Pod that
  may not vouch for itself (`main.py`): the hash is recomputed by the node from the mount, and all
  the container is trusted to say is which library it is.

**§8.4 is true from the `0.2.0` listing (SUP-1384).** SUP-1394 left the container behind
`guardrails.enabled`, off by default, rather than in every Pod: a chart that rendered it
unconditionally would have to name an image digest, `listing/tests/app.sh` requires the declared
digests to be exactly the rendered ones, and a digest is copied from the build that pushed it and
never invented. `0.2.0` is the first listing whose images include a `guardrails` digest and it turns
the flag on, so the container is in the Pod of all five recording organizations — inert in the four
laboratories, whose packs name no model, exactly as `records-mcp` is inert where a pack names no
dataset. The flag stays in the chart, because a chart version serves deployments that are not this
listing; what the listing says is that this version has the sidecar, and therefore one digest.
Before `0.2.0`, a node whose pack signed rails and whose Pod had no sidecar refused to start, so the
two could never silently disagree.

### 9. Node facts for the standards table

The Overview screen gets one table, "Standards in this node", with a live fact per row and a link
to where the standard acts (SUP-1375 comment of 09:11; SUP-1377 draws it). Facts come from the
node, typed, and are never written into the UI copy.

`GET /internal/console/facts` (viewer) serves `nodeFactsSchema`: one entry per standard id with
the fields below, every version read at start from the installed package's manifest
(`createRequire(import.meta.url)("<package>/package.json").version`), every identifier from the
documents the node already holds, and `null` where a fact is unavailable rather than a default.

| id | facts | source |
|---|---|---|
| `mcp` | server name, `@modelcontextprotocol/sdk` version, tool names | `records-mcp` initialize result over loopback |
| `a2a` | `@a2a-js/sdk` version, the four schema ids the Agent Card advertises | `packages/schemas` registry |
| `spiffe` | stable SPIFFE ID, instance | `identity.json` |
| `oauth21` | passport profile ("task-bound JWT, holder-of-key, compatible with `draft-ietf-wimse-workload-creds-02`"), OIDC issuer and client id when configured | `packages/passport`, §1.3 |
| `cedar` | `@cedar-policy/cedar-wasm` version, Cedar language version, meaning hash and generation | `policy.loaded`, §3 |
| `guardrails` | library version, config hash, or `null` where the pack names no model | §8 |
| `rats` | this cloud's attestation type (`challengeType`), the evidence digest the pack declares, and who last observed this node's signer binding (peer hostname and time) — the node does not attest itself (ADR-009) | the pack, `handshake.peer.identity` spans received |
| `otel` | `@opentelemetry/sdk-node` version, receipt key kid, ledger size | `packages/receipts`, §3.8 |

The gate does not serve this document publicly: the Overview is behind the login, and the public
status page already carries the hashes a peer needs.

**As built (SUP-1387).** Three corrections this record keeps rather than hides, each made in the
build and reviewed with it:

- The id of the OAuth row is **`oauth`**, not `oauth21`: it is the id the merged console's own
  standard set uses for the chip and the row (`apps/dashboard/src/copy/operator.ts`), and one
  spelling is the whole point of there being one set.
- **No `attestationType`.** The challenge type is in the evidence document the cloud serves, which
  peers read and this process never does; a node does not attest itself (ADR-009), so the `rats`
  row serves the digest the pack declares, the cloud and API build that collect the evidence, and
  the last peer that attested this node — a responder-side handshake, which only happens after that
  caller read this node's evidence over a pinned channel and accepted it.
- **No `generation` yet.** It arrives with the sealed state of §3 (SUP-1380). Until a node keeps
  generations the field is absent, because `0` would claim a history it does not have.
- **The `guardrails` entry is `guardrailsFactsSchema` of `packages/schemas/src/guardrails.ts`**, the
  shape SUP-1394 declared for this table and for `verify`, served from `GuardrailsService.facts`.
  The row was `null` on every deployment while the rails were nobody's; it is a fact wherever the
  pack signs them, and `null` is still the answer where it signs none.

The version read also departs from the recipe above, which does not work in this repository:
pnpm's layout puts a transitive dependency out of reach of `apps/node`, two of the four packages
export no `./package.json`, and `@modelcontextprotocol/sdk` exports one that is a `{"type":"module"}`
stub with no version in it. The entry the code imports is resolved instead and the nearest manifest
whose `name` matches is read (`apps/node/src/console/installed-version.ts`); a version that cannot
be established is absent rather than defaulted.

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
- **NeMo Guardrails as the LLM caller** (the sidecar talks to the Router). Then the pinned
  channel and the evidence check would have to be re-implemented in Python, or dropped. Rejected;
  the sidecar runs rails and the node keeps the channel.
- **A Node port or binding of NeMo Guardrails.** Nothing exists; writing one is a stub that
  pretends. Rejected.
- **Refuse an import signed by unknown keys** (the first draft of §3.7). Correct against a forged
  archive but, since every listing version is a new deployment with a new signing key, it made
  every release discard the applied history (DevOps review). Rejected; the anchor is the officer
  key over generation 0, and keys are adopted as retired.
- **Four-eyes approval in stage 2.** Right for a real deployment; a second officer on camera is
  not what the stage asks. Designed as `settings.approvals.required: 1|2` and deferred.
- **Keycloak as a component of the cohort-agent chart** (SUP-1390, PR #86, built from the #83
  draft of this record and measured on kind). One deployment per organization and a sign-in that
  works the moment the listing is deployed, with the realm document attested beside the node. But
  Keycloak and PostgreSQL then sit inside the digest **every peer** approves: each Keycloak patch
  is a new listing version and a re-signing of every peer's pack (§7.2), for a change that has
  nothing to do with what the node does with data; `idp.evidence_digest` on every receipt becomes
  the deployment's own digest and says nothing; and an organization with a provider of its own
  runs an unused Keycloak in every node. Rejected on 2026-12-31. The identity provider is a
  separate deployment in the organization's own cluster space, pinned through
  `trust.identityProvider.evidence` (§6), and the officer changes it in settings (§5.4) without
  touching any peer. What #86 built carries into SUP-1378's listing unchanged in substance: the
  realm `cohort` (composite roles, `cohort-console` with PKCE S256 required, not full-scope, the
  audience mapper, `basic` for `auth_time`, the browser flow with OTP conditional on `officer`),
  the idempotent bootstrap Job fed from a Secret, the derived-credential rule, the `identity.py`
  and `realm.py` invariants, and the measurements.

## Consequences

- `docs/product-surface-contract.md` rule 2 ("a console write cannot change a signed document")
  is superseded for a node whose pack names an identity provider; the proposal endpoints remain
  for a node whose pack does not, and the document says so at the top of that rule.
- New span names in `packages/receipts/src/attributes.ts`: `boundary.applied`, `peers.applied`,
  `settings.applied`, `session.started`, `session.stopped`, `session.closed`, `key.rotated`,
  `console.initialised`, `state.restored`, `set.imported`. New attributes under `actor.*`,
  `idp.*`, `change.*`, and `peer.signing_key_kid`. `verify` steps 3a and 5a (§2.5).
  `identity.json` gains `keys.signing` and `keys.retiredSigning[]` — and, since SUP-1430,
  `keys.retiredIdentity[]` and `keys.retiredReceipt[]`, which a deployment with a claim publishes
  after its first restart; the schema in `packages/schemas/src/handshake.ts` is extended, not
  replaced, and version stays `'1'` because the additions are optional for a node whose pack names
  no provider. Extended and not replaced matters twice over: that schema is what the gate's
  admitted-caller envelope carries a caller's document in, and it is `.strict()`, so a field a
  build does not know about refuses every handshake whose caller has it.
- `trustProvenanceSchema` gains `officer`, `sections[]` and `superseded[]`, all optional, and the
  version stays `'1'` for the reason `identity.json`'s additions leave it there: every recording
  made before SUP-1458 and every export archive carries a document without them, and a reader that
  finds only `records` reads it exactly as it did. What is **not** optional is a node that has them
  publishing them — `PublishedTrustChain` is the shape both publishers take, with the three
  required.
- `HandshakeHello` gains an optional `requesterSessionId`; a responder that receives none, or a
  `0.1.8` gate that drops it, files under its configured id as today. The proof binding is
  unchanged until the Q23 bump.
- The receipt recorder is a boot-time singleton built from one `config.sessionId`
  (`apps/node/src/receipts/receipts.module.ts`); console-started sessions and the ledger store
  make it per-session and created on demand, which touches every span site. SUP-1380 and
  SUP-1382 are sized for that refactor, and `verify` gains `--session <id>`.
- The egress gateway gains the live-hash check of §4.2; `evaluateEgress` reads the engine's hash
  in force beside the admitted scope.
- The three places that announce the policy signer read the set in force's signer kid (§2.5).
- The console cannot pin a cloud root: `policy pin-root` stays a CLI step because the quote
  verifier is BUSL-1.1 code confined to `apps/verify`. Approving a peer in a cloud with no pinned
  root is: run `pin-root` on an operator's machine, import the pinned-root document through
  `POST /internal/console/roots/import` (officer), then approve. **What the node checks is the
  document, and never the cloud** (`RootsImportService.#validate`, SUP-1419): the shape, against
  `pinnedRootSchema`; that the `fingerprint` recorded in it is the fingerprint of the certificate
  beside it; that `quoteVerdict.verified` is true and `quoteVerdict.networkType` is `trusted` —
  the two assertions `TrustStore.load` holds a pack's own roots to; and that this organization
  does not already pin that root for that cloud. Each refusal is a 422 naming the field. It cannot
  re-verify the quote and does not re-derive `verdictHash`, which the schema leaves optional and
  which travels onto the receipt as the pin-time run recorded it; the `root.imported` receipt
  therefore says `quote.verified_by: cli`, and the peers screen says "pinned with the
  command-line tool" rather than implying the console verified a quote.
  **The body wraps the document rather than being it** (SUP-1419): an import is a generation of
  the trust chain like any other, so `baseGeneration` is its compare-and-swap — without one, two
  imports read at the same moment both land on one generation number — and `reason` is what every
  other link of that chain carries. The document itself travels verbatim inside it, which is the
  part that matters: a console that re-authored it would be a console deciding something about a
  root.
- The receipt store gains retention (`bundle.pruned`); `verify --from` of a pruned session reads
  the ledger's manifest hash and reports `missing`, not `failed`.
- The chart gains a PVC, moves receipts onto it, mounts the pack into the dashboard container and
  gives it the console URL; `listing/tests/run.sh` gains the state-claim invariant. The listing
  gains no parameter and two outputs. The evidence digest moves once, with version `0.2.0`.
- The pack schema (`packages/schemas/src/policy-set.ts`) gains `trust.identityProvider` (optional)
  and `credentials.stateKey` (required when `identityProvider` is present) and
  `credentials.oidcClientSecret` (optional); `tools/make-pack.mjs` writes them.
- `TrustStore` gains `replace()`; the gate pulls `GET /internal/trust/applied` and gains no
  route.
- `packages/boundary` gains `boundaryOf(slots, summaries)`, the inverse of `boundarySlotsOf`, with
  a round-trip property test: `boundarySlotsOf(boundaryOf(slots, summaries)) == slots` and the
  meaning hash of each committed set is reproduced from its own slots and its own summaries,
  which is what catches a compiler that re-authors an officer's line.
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
| Q16 | Keycloak's evidence on the recording clouds: digest per cloud build, whether its signer is hardware-bound at the floor, and the exact JWKS and issuer URLs for the five realms. **Answered (CTO review of SUP-1378, 2026-12-31).** The provider is the catalog listing `organization-identity` 0.1.1 (`Super-Protocol/swarm-marketplace-catalog` #150, chart `charts/organization-identity`), one deployment per organization in a cluster space of its own on the organization's cloud. *Digest*: one number on both clouds, `10adda8ed02192a20391ed9acc2058524327159293cf4baf362044e893affb37` over 18 resources, declared as `expectedDigest` and read back from all five published evidence documents (the JWS payload's `evidenceDigest` is the same number base64url-encoded); the Ingress host and the vendored StatefulSet's namespace-dependent Helm checksum are the two excluded fields. *Signer*: **not hardware-bound** on the recording clouds — the evidence carries `rootCaTeeQuote.status: not-implemented` and an RS256 JWS bound to the TLS leaf (`certFingerprint`), the same floor as every application on these clouds; `trust.identityProvider.evidence` therefore pins the cloud root and the digest exactly as peers are pinned (ADR-001 item 6), and a hardware-bound signer is a platform item, not a listing one. *URLs*: issuer `https://cohort-rec-<org>-idp.conf-apps.superprotocol.dev/realms/<org>` for `pharma` (cohort-rec-a) and `clinic`, `lab-a`, `lab-b`, `lab-c` (cohort-rec-b); discovery at `<issuer>/.well-known/openid-configuration`, JWKS at `<issuer>/protocol/openid-connect/certs` (one RS256 `sig` key and one RSA-OAEP `enc` key per realm); evidence at `https://<idp-host>/.well-known/swarm-evidence`. *Realm contract as delivered*: the realm is named after the organization (not `cohort`) and the client id is `cohort-agent` (not `cohort-console`) — both are pack fields, §1.3's defaults are unaffected; `realm_access.roles` is in the access token (the `roles` default scope stays), plus a flat `roles` claim in both tokens and userinfo; an audience mapper puts the client id into `aud`; the three roles are plain realm roles outside `default-roles-<realm>`; PKCE S256 required, implicit and password grants refused (measured); access tokens 300 s, SSO idle 30 min and max 10 h, refresh tokens single-use, brute-force protection on, `basic` scope default so `auth_time` is expected in the access token (unverified until SUP-1379 reads one). *Still open, sent back as SUP-1397*: conditional OTP on `officer`; the `email` and `profile` default scopes put e-mail and name into the access token, against §3.3; `allowLocalhost` is on for the five recording deployments until the stage-3 redeploy. **Update (CTO review of SUP-1397, catalog #152 in review):** conditional OTP on `officer` is delivered as a role-conditional copy of the browser flow (`browser-officer-otp`, switch `officerSecondFactor` default on, attested in the `idp-bootstrap-policy` ConfigMap, so a deployment with it off publishes a different digest); the officer enrolls a TOTP app at the first sign-in; the `email` and `profile` default scopes are dropped and a client-level mapper puts the e-mail into the ID token and userinfo alone; the username stays in every token as `preferred_username` through a client-level mapper, because §3.3 records it from the access token (sent back on #152, which had dropped it with `profile`); `name`, `given_name` and `family_name` are in no token. **0.1.2 merged** (catalog #152, 2026-12-31): *digest* `8d3b33b3b00092e9e999235ad3afa9f1fb14e872af9aed4d1665dff14b94435e` over 19 resources (0.1.1's 18 plus the `idp-bootstrap-policy` ConfigMap), one number on both clouds from the five recreated deployments, declared as `expectedDigest`; it holds for `officerSecondFactor` on. The client is no longer full-scope and maps exactly the three roles, so `roles` and `realm_access.roles` carry only `officer`, `operator`, `viewer` — no `default-roles-<realm>`, `offline_access`, `uma_authorization`, no `resource_access` (§1.2's ignore rule still applies to any other provider). `preferred_username` is in every token and userinfo. An optional first officer (`firstOfficer.{username,email,password}`, created once with `UPDATE_PASSWORD` and `CONFIGURE_TOTP`) and a `createTestUsers` switch are listing parameters; a chart test (`charts/tests/identity_realm.py`) guards the client scope, the kept default scopes, the access-token mappers, the OTP-subflow assertion and the JSON escaping from the rendered script. The five recording deployments were then recreated on the published `0.1.2` itself (an rc served from the stand's own chart repository cannot `adopt-version` the catalog version: `source.repoUrl` differs), and all five report `matchesExpected: true` — the first time the declared digest was checked against a deployment of the declaring version; issuers unchanged, 25 of 25 Playwright checks passed | CTO (answered); SUP-1397 for the remainder | SUP-1379 start |
| Q17 | Realm backup and restore procedure, and whether a restore keeps the realm's signing keys. **Answered (DevOps on SUP-1397, accepted by the CTO, 2026-12-31).** Measured on cohort-rec-a: a `pg_dump -Fc` of a live realm's database, taken in an unpublished window through the namespace kubeconfig the cloud hands the owner (`clusterSpace { kubeConfig }`), restored with `pg_restore --clean --if-exists --no-owner` onto a fresh deployment of the same chart with Keycloak scaled to zero, published the source's JWKS unchanged — the same RS256 `kid` and the same RSA-OAEP `kid` — with the source's users; 139 s from scale-down to a ready Keycloak. So the keys live in the realm database and **a dump-and-restore keeps them**: a restored realm verifies every token the source signed, under the issuer of whichever hostname answers. The dump is the backup and is a secret (private keys, password hashes); the admin API's partial export carries neither keys nor users and is not a backup. Caveat: the dump brings the source's master `admin` password and client secret, so a restore target must be created or reconfigured with the source's `adminPassword` and `clientSecret`, or its next bootstrap run cannot sign in. The two README errors noted in the SUP-1378 review are corrected in 0.1.2: the bootstrap Job re-runs on a secret-only reconfigure through a salted `checksum/bootstrap-env` pod-template annotation (measured on Laboratory B: the cloud re-created the Job on a display-name-only change and left it alone on a no-change reconfigure); and the recovery after a VM boot empties the volume is **unpublish → reconfigure (same parameters) → publish**, 285 s to a completed bootstrap — unpublish → publish alone came back with no pods and a 404 issuer on this cloud build (Laboratory C). Chart README *Backup*, *Restore*, *After a VM boot* and *Rotation* carry the procedures | CTO (answered) | — |
| Q18 | Storage classes the recording clouds offer and what backs them, whether 1 Gi binds, and that a bound claim's cluster-filled fields do not move the snapshot (clinical-documentation suggests not; unmeasured for this listing). Goes into the `0.2.0` measurement. Partial answer (DevOps, SUP-1390, 2026-12-31, read-only): a tenant credential cannot list StorageClasses; every PVC on `cohort-rec-a` and `cohort-rec-b` is `local-path` (`rancher.io/local-path`, default, `Delete`, `WaitForFirstConsumer`, `/var/lib/rancher/k8s-storage`), the only class in swarm-cloud's source; it is backed by the LUKS state disk that sp-vm `luksFormat`s with a random key on every boot, so a boot empties every claim; no durable class exists anywhere in the platform (the one Longhorn manifest in sp-vm is not shipped). Each cloud has 4 nodes (3× DC8es_v6 + 1× DC16es_v6); free capacity a: 26.25 CPU / 124.7 GiB / 1052 GiB, b: 20.05 CPU / 115.5 GiB / 1046 GiB, CPU the binding axis. **Measured for the identity listing (CTO review of SUP-1378):** its PostgreSQL claim (`volumeClaimTemplates`, no `storageClassName`, 2 Gi) binds on `local-path` on both clouds, and a bound claim does not move the digest — all five deployments publish one number with the claim bound. 1 Gi and the `0.2.0` node claim remain for SUP-1384 | DevOps with Developer (SUP-1384) | SUP-1384 |
| Q22 | NeMo Guardrails: the library version to pin, the sidecar image and its resource floor, and the custom LLM provider that calls back to the node's loopback relay (§8). **Answered** (Developer, SUP-1394, 2026-12-31, measured): library `nemoguardrails[server]==0.25.0` (released 2026-11-19, the current release; Python `>=3.11,<3.14`), pinned with every one of its 80 dependencies by hash in `apps/guardrails/requirements.txt` and installed with `--require-hashes`. Image `python:3.12.12-slim-bookworm` by digest, 634 MB, carrying the library and the relay provider and no rails configuration. The provider implements the library's own `LLMModel` protocol (`generate_async` / `stream_async`; 0.25 dropped the LangChain binding, so no LangChain is installed) and is registered as `cohort_node_relay` before the first configuration loads; streaming is refused rather than faked. Resource floor measured on the built image against a stub relay at three limits: **100m** → ready in 22 s, 0.50 s of rails per model call; **250m** → 8.1 s, 0.17 s; **500m** → 4.1 s, 0.09 s. Memory is flat at 82 MiB resident at rest and 88 MiB after a run of completions, and it survives the cluster's 128Mi floor with 39 MiB to spare. **Declared: 250m / 256Mi** — the Clinic's run is one call per batch of notes, so per-call cost is what the CPU buys (0.17 s × ~86 calls ≈ 15 s added to a run, against ≈ 43 s at 100m), and the memory is 256Mi for headroom rather than need. Readiness probe `initialDelaySeconds: 20` follows from the 100m figure, so the probe holds even where a cluster throttles harder than the request | Developer (SUP-1394) | stage 2 |
| Q23 | Handshake protocol bump that binds `requesterSessionId` into the `HandshakeProve` JWS, once every organization runs `0.2.0` | CTO with Developer | stage 3 |
| Q19 | The compiler from slots to Cedar: the five committed policy shapes round-trip; whether a set an officer hand-wrote outside those shapes is editable in the console at all (proposal: shown read-only with "edit the files and re-sign", never silently rewritten) | Developer (SUP-1380), Design Engineer (SUP-1377) | SUP-1380 start |
| Q20 | Four-eyes approval as a setting: schema and flow, deferred past stage 2 | CTO | after SUP-1383 |
| Q21 | Platform sealing for the state key (node-local attestation API), which would retire the deployer residual in §6 | CTO, platform roadmap | — |
| Q24 | `acr` after an OTP sign-in. On `organization-identity` 0.1.2 the access token's `acr` is `"1"` whether or not the OTP step ran, because the realm maps no levels of authentication, and no `amr` is emitted; §1.2's `actor.acr` / `actor.amr` and §6's "visible as such" therefore say nothing yet. For 0.1.3: an `acr.loa.map` on the realm and a *Condition - Level of Authentication* on the OTP subflow so an OTP sign-in returns a distinct `acr`, measured on the stand; until then the console must not present `acr` as evidence of a second factor | DevOps (0.1.3), CTO decides | before SUP-1380 publishes receipts with `actor.acr` |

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
| `POST /internal/console/boundary/apply` | officer | `boundaryApplySchema {slots: BoundarySlots (whole set), summaries: Record<policyId, string>, baseGeneration, reason}` — no actor field; → 200 `boundaryAppliedSchema {generation, policyHash, previousHash, receiptSpanId}` | `applied/<g>/`, `boundary.applied` |
| `POST /internal/console/boundary/preview` | officer | `boundaryPreviewSchema {slots: BoundarySlots (whole set), summaries, baseGeneration}` → 200 `boundaryPreviewedSchema {lines: the compiled Cedar, policyHash: the meaning hash this set would have, baseGeneration, basePolicyHash: the hash in force at it, wouldClose: {agreements, sessions}}` — the same compiler and hash `apply` uses, so the review screen shows the diff and the hash the officer is about to apply (SUP-1377 decision 3); 409 on a stale base as for `apply`. Nothing is signed, nothing is written, no receipt | — |
| `POST /internal/console/boundary/proposals` | operator | unchanged; kept for a node without a provider | in-memory, as today |
| `GET /internal/console/peers` | viewer | `consolePeersSchema` + `generation`; each approved peer carries `open: {agreements, sessions}` — what a revoke would close (§4.2), so the revoke confirmation can say so before the officer applies it | — |
| `POST /internal/console/peers/inspect` | officer | `{hostname}` → `peerInspectionSchema` — the four checks' verdicts over a pinned channel, the observed digest, the identity document; nothing applied | `handshake.peer.*` spans as for any verification |
| `POST /internal/console/peers/apply` | officer | `peersApplySchema {baseGeneration, add?: PackPeer, approve?: ApprovedDigest, revoke?: {hostname, digest?}, reason}` → `{generation, receiptSpanId}` | `trust/<g>.json`, `peers.applied`; closes sessions on revoke |
| `GET /internal/trust/applied` | gate (loopback, pulled on every hello and `/a2a` request, 1 s cache) | `appliedTrustSchema {generation, trust, signature, closed: [{hostname, exchangeHash?, reason, sinceGeneration}]}` | — |
| `GET /internal/console/sessions` | viewer | `sessionListSchema`, many rows | — |
| `POST /internal/console/sessions` | operator | `sessionStartSchema` + `parameters {criteria, attributeClasses, peers[], outputKinds[]}` → `{sessionId}` | `sessions/<id>.json`, `session.started` |
| `POST /internal/console/sessions/<id>/stop` | operator | — | `session.stopped`, `session.closed` per agreement |
| `GET /internal/console/settings` | viewer | `settingsSchema {organization, model, sampling, dataSource, identityProvider, approvals, generation}` | — |
| `POST /internal/console/settings/apply` | officer for `organization`, `model.endpoint`, `identityProvider`; operator for `model.sampling`, `dataSource` | `settingsApplySchema {section, value, baseGeneration, reason}` | `settings/<g>.json`, `settings.applied` |
| `GET /internal/console/data-sources` | operator | `{datasets: [{datasetId, declaredInBoundary, attributeClasses, synthetic, noteCount?, identifierCount?}]}` from `records.listDatasets`, joined to the signed set and to the identifier set `node` loaded (§5a) | — |
| `POST /internal/console/keys/rotate` | officer | `{reason}` → `{kid, previousKid, receiptSpanId}` | `keys.json`, `key.rotated` |
| `POST /internal/console/roots/import` | officer, fresh | `rootImportSchema {root, baseGeneration, reason}`, where `root` is `pinnedRootSchema` exactly as `policy pin-root` writes the file → 200 `rootImportedSchema {generation, trustHash, previousHash, receiptSpanId, cloud, fingerprint}`; 409 on a stale base and 422 with the field, as the peers apply answers them (SUP-1419) | `trust/<g>.json`, `root.imported` (`quote.verified_by: cli`) |
| `GET /internal/console/facts` | viewer | `nodeFactsSchema` (§9) | — |
| `GET /internal/console/export?includePrivate=` | officer | `consoleExportSchema` — one archive (`application/json`, §3.7a item 1); `?includePrivate=true` adds the private store and needs a fresh authentication (§3.7a item 3) | — |
| `POST /internal/console/import` | officer | `consoleExportSchema` → 200 `setImportedSchema {generation, trustGeneration, policyHash, source, adoptedKeys, receiptSpanId}`; 422 `{field}` with `officer` for an archive another officer's generation 0 signed | `applied/<g>.json`, `trust/<g>.json`, `set.imported` |
| `GET /internal/console/ledger` | viewer | `ledgerSchema` — the organization-level receipts with their signatures | — |
| `GET /.well-known/cohort-agent/ledger/` (gate) | public | the same, as a bundle | — |

Dashboard routes: `/auth/login` (redirects to the issuer with PKCE and `state`), `/auth/callback`,
`/auth/logout` (RP-initiated logout at the issuer, then clears the session); every page and
`/api/*` route except `/api/healthz` requires the session cookie and forwards the access token.

Receipt attribute names, fixed here so the copy file and `verify` can be written against them:
`actor.role`, `actor.subject_hash`, `actor.token_hash`, `actor.token_jti`, `actor.auth_time`,
`idp.issuer`, `idp.kid`, `idp.evidence_digest`, `change.reason_hash`, `change.generation`,
`policy.previous_hash`, `settings.section`, `session.parameters_hash`, `session.reason`,
`key.previous_kid`, `peer.signing_key_kid`, `actor.acr`, `actor.amr`, `state.found`,
`quote.verified_by`, `guardrails.config_hash`, `guardrails.version`, `guardrails.input_rails`,
`guardrails.output_rails`, `guardrails.outcome`, and on `set.imported` (§3.7, SUP-1404)
`import.source_host`, `import.source_evidence_digest`, `import.source_generation`,
`import.generations`, `import.adopted_kids`.
