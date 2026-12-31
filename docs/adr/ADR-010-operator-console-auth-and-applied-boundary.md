# ADR-010: The operator console — OIDC identity and roles, an organization key held inside the workload, applied changes, durable state

Status: proposed by the CTO (SUP-1375, stage 1), for review by the Design Engineer (console UX),
DevOps (the identity component) and the Developer (stage 2). Date: 2026-12-31. Supersedes
[`docs/product-surface-contract.md`](../product-surface-contract.md) rule 2 when stage 2 lands, and
amends ADR-003 item 6, ADR-007 item 6 and the "board hostname" consequence of ADR-009.

## Context

Cohort Agent today is a read-only product. The Session Room, Receipts and Verify show what the node
did; the Organization Console shows the boundary and the peers and lets a person **propose** a
change, which the node records and applies to nothing (`ConsoleService.proposeBoundaryChange`,
`apps/node/src/console/console.service.ts:130`). The reason is in ADR-003 item 6 and ADR-007 item
6: the two documents the console is about — the Cedar policy set and the `trust` section of the
organization pack — are signed by a privacy officer **out of band** with an ES256 key the browser
does not hold, and the node refuses to start on either document unsigned (`TrustStore.load`,
`packages/peer-attestation/src/trust-pack.ts:142`; `loadNodeConfig`,
`apps/node/src/config/node-config.ts:161`). Applying a change is `tools/make-pack.mjs`, a
re-signed Secret and a marketplace `reconfigure`.

Denis reviewed the live stand on 2026-12-31 and ruled that this must become a real operator product
now: a person signs in to their organization's console with the organization's identity provider
and **does** things — edits the boundary and applies it, approves and revokes peers, runs sessions,
binds data sources, administers the organization — and every one of those is signed and recorded
with who, when and what. The honesty rules of ADR-008 and ADR-009 do not move: nothing on screen
the node did not sign or record, and every claim stated with what it proves and what it does not.

Four facts constrain the design.

1. **A key that leaves the workload proves nothing about the workload.** The node's identity and
   receipt keys are generated inside the attested process, non-extractable, and published in
   `identity.json` (`generateNodeKeys`, `packages/peer-attestation/src/keys.ts:29`; ADR-001 item
   3). A signature by a key the officer holds on a laptop is the officer's; a signature by a key
   the node holds is the deployment's. The product needs the second kind on the officer's
   authenticated request, which is what "the node signs with the organization key it holds inside
   the enclave" means.
2. **A non-extractable key does not survive a restart, and the product needs durable state.** A
   process-lifetime key cannot be the long-lived signer of an organization's boundary, and a
   console whose applied changes vanished with the Pod would be the proposal recorder with a
   different name. Something has to persist, and the node has nothing durable today: the receipt
   store is an `emptyDir` (`listing/chart/templates/deployment.yaml:273`), the tenant credential
   of a published space grants `get list watch` and cannot write a Secret (architecture 2.7), and
   the dashboard has "no database, no cache, no write path" by decision (ADR-009 item 6).
3. **The storage a Swarm cloud offers is the confidential VM's own disk.** The cluster ships
   `rancher/local-path-provisioner` (`Super-Protocol/sp-vm`, `src/hauler/files/configs/rke2-airgap.yaml:29`), so a
   PersistentVolumeClaim lands on the node VM's encrypted state disk — which is **wiped and
   re-encrypted on every boot of the VM** (`Super-Protocol/sp-vm`, `README.md:309`). Durable means "survives a Pod
   restart and a redeploy", not "survives the host rebooting". Anything the organization cannot
   afford to lose has to leave the Pod as an export.
4. **One listing version has one evidence digest per cloud build** (ADR-007 item 6). Everything
   per-deployment reaches the containers through the pack Secret or the excluded ConfigMap; a
   component that is a switch gives one version two digests, which is why the board is "fixed on"
   (`listing/README.md`). Keycloak alongside the node is therefore either in every deployment or in
   none.

The catalog already runs Keycloak alongside a tenant application — `conversational-analyst-identity`
(`swarm-marketplace-catalog/charts/conversational-analyst-identity`), Keycloak 26 from the vendored
bitnami chart, a realm bootstrap Job, a measured 768 MiB heap cap under a 2Gi limit, the
`-XX:-UseBASE64Intrinsics` mitigation for CVE-2026-114938, and the lesson that a bootstrap script
rendered with credentials in it is a credential in a published evidence snapshot (its Chart.yaml
history, SUP-711, SUP-896, SUP-925). This design reuses those decisions rather than re-measuring
them.

## Decision

### 1. Identity: OIDC, Keycloak in every deployment, three realm roles

- **Every deployment ships an identity component.** The chart gains a `cohort-identity` Deployment
  (Keycloak 26.x from the vendored bitnami chart, image pinned by digest in the listing), a
  PostgreSQL container with its own PersistentVolumeClaim, a Service, an Ingress host and a realm
  bootstrap Job. It is fixed on, like the board, for the reason in Context fact 4. The listing's
  form gains one hostname, **Identity hostname**, immutable like the other two, because the
  issuer URL every token names contains it.
- **Realm `cohort`, three realm roles, composite.** `viewer` may read every screen; `operator`
  includes `viewer` and may run sessions, bind data sources and edit agent settings that are not
  trust; `officer` includes `operator` and may change the boundary, the peers and their approved
  versions, the model endpoint's trust, the organization's settings and its key. The roles are the
  whole authorization vocabulary of this product; there is no fourth and no per-screen grant.
- **One confidential client, `cohort-console`**, Authorization Code with PKCE, redirect URI on the
  board hostname only. The dashboard holds the session server-side in an encrypted, `httpOnly`,
  `SameSite=Lax` cookie; the browser never sees a token. Refresh with the refresh token; sign-out
  ends the Keycloak session too (RP-initiated logout).
- **The first officer is created by the bootstrap Job** from values that reach it as environment
  from a Secret — username, e-mail, a one-time password — never from a rendered ConfigMap (the
  analyst chart's 0.5.3 lesson). The realm admin password and the client secret are generated by
  the chart into the same Secret. The realm JSON the Job applies is identical in every deployment
  and attested in full.
- **Officers need a second factor.** The realm's browser flow requires OTP for a principal holding
  `officer` (conditional OTP on the role); the first officer configures it at first sign-in. A
  boundary change authorized by a password alone is the one thing a stolen laptop would buy, and
  the receipt would say the officer did it.
- **An organization with its own identity provider brokers it through Keycloak**, with a role
  mapper from the provider's groups or claims to the three realm roles. Keycloak stays the issuer
  the node trusts, so the node's trust configuration is one issuer and one audience for every
  organization, and a provider outage degrades to "sign-in unavailable" rather than to a second
  verification path in the node. Brokering is configured in Keycloak's own admin console, linked
  from Organization settings; the console shows what Keycloak reports and does not re-implement
  it.
- **What stays public does not move.** The gate hostname serves exactly what ADR-001 item 2 and
  `docs/deploy-your-organization.md` list, unauthenticated, including `/public/status` and the
  receipt bundle; a peer must be able to read all of it before it trusts anything here. The board
  hostname is entirely behind the login, which closes the "board hostname is the organization's
  own surface to protect" consequence of ADR-009 — and is what makes a `synthetic: false` data
  source permissible at all (item 7).

### 2. The node is the enforcement point; the dashboard is a client

- Every call the dashboard makes to `/internal/console/*` carries the signed-in principal's access
  token as `Authorization: Bearer`. The node verifies it — signature against the issuer's JWKS,
  `iss`, `aud`, `exp`, `azp` — reads the realm roles out of it, and refuses with 401 or 403 before
  any handler runs. Reads require `viewer`; the write each handler performs names the role it
  requires. The issuer URL and the audience reach the node through the excluded public ConfigMap,
  beside the hostnames; the JWKS is fetched over the cluster Service and cached, with the issuer
  check against the public URL (Keycloak's hostname setting makes both true at once).
- The dashboard enforces nothing the node does not: it hides a control from a role that may not use
  it, and the node is what refuses. A refusal is logged with the principal and the path and is
  **not** a receipt: the bundle is published, and a list of failed attempts with usernames in it is
  a leak with no verifier that needs it.
- `/internal/session/receipts`, `/internal/session` and the bundle paths stay what they are for the
  dashboard container on loopback; the login is in front of the screens that render them.

### 3. The organization key: generated inside the workload, wrapped to the organization's Secret

- At first start on an empty state volume the node generates an ES256 **organization key**,
  exactly as it generates the identity and receipt keys, and **wraps** the private half (AES-256-GCM
  key wrap, key derived by HKDF-SHA256 from `credentials.stateKey` in the pack Secret, with the
  organization id as the info string) onto the state volume. At every later start it unwraps it.
  The key exists in clear only inside the process; the volume holds ciphertext a reader without the
  Secret cannot open, and a volume written by another deployment's Secret cannot be unwrapped here,
  so a substituted volume fails to start rather than loading somebody else's boundary.
- `identity.json` gains a third key, `organization`, with its RFC 7638 `kid`, beside `identity` and
  `receipt`; previous organization keys are listed with the interval they signed in, so a set
  signed before a rotation stays checkable from the document alone. The schema change is
  versioned and the verifier accepts both forms.
- **The organization key signs the documents the officer used to sign**: the policy-set manifest
  (`policy-set.sig`, the same compact JWS over `JCS(policy-set.json)`, `kid` now the organization
  key's), the pack's `trust` section (`trustSignature`), and the new settings documents of item 7.
  `verify`'s existing signature checks apply unchanged with the key read from `identity.json`
  instead of from the pack's `officer` field. The out-of-band officer key stays supported as an
  **import**: a set signed by an officer JWK and imported in the console is applied under both
  signatures, and the receipt names both.
- **Key rotation** is an officer action: a new key is generated, a `organization.key.rotated`
  receipt signed by the **old** key names the new `kid`, every live document is re-signed by the
  new key with a receipt each, and the old public key moves to the previous-keys list. There is no
  export of a private key, ever; "export the key" is not a feature and the console does not offer
  it.

### 4. Authorization is the OIDC token, and it is archived like a signature

- Every applied change writes a receipt — `boundary.applied`, `peer.approved`, `peer.revoked`,
  `settings.applied`, `source.bound`, `organization.key.rotated`, `session.started`,
  `session.stopped` — with the actor as attributes: `actor.iss`, `actor.sub`, `actor.name` (the
  token's `preferred_username`), `actor.roles`, `token.jti`, `token.hash` (SHA-256 over the JWS),
  plus what changed: the meaning hash before and after, the file-manifest hash of the new set, the
  signing `kid`. E-mail addresses are not recorded: the bundle is published.
- **The token itself is archived in the session bundle**, under `authorizations/<jti>.jws`, with
  the issuer's JWKS as fetched at that moment under `authorizations/jwks/<issuer-kid>.json` and the
  issuer's discovery document. `verify` gains a step: for every applied change, the archived token
  verifies against the archived JWKS, names the recorded actor, carries the role the change
  requires, and was valid (`iat` ≤ receipt time ≤ `exp`) when the receipt was written. The step
  is in the camera vocabulary of ADR-006 like the others.
- **What this proves and does not** (ADR-008 discipline): it proves the identity provider the
  organization configured asserted that a principal holding `officer` authorized this exact change
  at this time, and that the attested node signed the result. It does not prove who was at the
  keyboard, and it does not prove the identity provider's own integrity — an organization that
  brokers its own provider is trusting that provider, which is the point of letting it. The
  sentence that may not be spoken: "the officer's cryptographic signature". What may be said:
  "signed by the organization's node on the officer's authenticated request, recorded with the
  authorization".

### 5. Durable state: one volume, the pack as bootstrap, the export as the thing that survives

- The `node` container mounts a PersistentVolumeClaim, `state`, at `/var/lib/cohort-agent`. On it:
  the wrapped organization key; every applied policy set as a directory keyed by meaning hash with
  its signed manifest; the applied `trust` document and its history; the settings documents; and
  the receipt store, which moves there from the `emptyDir` so a session survives a Pod restart.
  Everything on it is either ciphertext or a signed document whose signature is checked at load;
  a file that fails its check stops the node, the way a bad pack does today.
- **The pack Secret is the bootstrap.** On an empty volume the node imports it: `trust` verified
  against the officer key it names as today, the policy set under `policies` imported as version
  1 and re-signed by the organization key, the model section and the study brief imported as the
  first settings documents, with `applied.by: pack` receipts. From then on the volume is
  authoritative and the Secret is read for `credentials` only; a changed pack in the Secret is
  **not** applied silently. Re-importing is an explicit officer action in Organization settings
  ("Import a signed pack"), and a replaced volume is a fresh bootstrap.
- **Export is a first-class action, and the only durability that survives a host reboot** (Context
  fact 3). Organization settings exports (a) the signed set — the policy-set directory with its
  manifest and signature, importable into another deployment or checked with `verify`; (b) the
  receipts of the organization, by session; and (c) a **state archive**: the whole volume,
  including the wrapped key, signed by the organization key. A new deployment given the same
  `credentials.stateKey` and the archive restores the organization — same key, same history — which
  is the recovery path after the VM boot that wipes the disk. The archive carries no secret in
  clear and no API key; it is still the organization's to keep private, because it is the whole
  boundary history.
- The identity component keeps its own PersistentVolumeClaim for PostgreSQL. It has the same
  reboot caveat, and the bootstrap Job is idempotent, so a wiped realm comes back with its clients,
  roles and the first officer and without the other users; Keycloak's own realm export is the
  mitigation and is linked from Organization settings. Stage 1 (DevOps) measures which
  StorageClasses the recording clouds actually offer and whether any survives a VM boot; a durable
  volume class is filed by the CTO as a platform item either way.

### 6. What peers see, and when a change takes effect

- Nothing new crosses an organization boundary. A peer learns of a boundary change exactly as it
  does today: the meaning hash in the next handshake's decision (`policyHash`,
  `packages/schemas/src/handshake.ts`) and in the receipts. `@summary` stays mandatory on every
  policy, so the sentence a peer's board shows is the one the officer applied.
- **A change takes effect at the next evaluation.** Handshakes and egress decisions always use
  the current applied set; every receipt already names the meaning hash it was decided under, and
  the bundle archives every set version a session touched, so `verify` replays each decision
  against the set that decided it. A session is not re-decided when the boundary changes
  mid-session; its later decisions simply use the new set and say so.
- Peer approvals (`approvedDigests`) and revocations apply the same way: a revoked version is
  refused at the next handshake with that peer and a pinned channel to it is dropped. There is no
  propagation to the peer; the peer's own pack decides what it approves of us.
- **Pinning a new cloud root stays with the CLI.** `cohort-agent policy pin-root` verifies the
  root's embedded TEE quote with the BUSL-1.1 WASM that may exist only in `apps/verify` (ADR-008,
  SUP-1260); the node image may not import it, so the console cannot pin a root. The console
  **imports** a pinned-root document produced by the CLI and shows its verdict; approving a
  version for a peer in a cloud whose root is already pinned is fully in the console, with the
  peer's evidence fetched and shown through the verifier the node already runs.

### 7. Sessions, agent settings and data sources

- **Many sessions per process.** The initiating node mints the session id (`s-` plus a ULID) and
  carries it in `HandshakeHello`; the responding gate files its receipts under the id it was
  given. `sessionId` leaves the Pod spec, `COHORT_SESSION_ID` is removed, and `verify --from`
  resolves a session by the id it is given, as it does now. The published handshake schema change
  is versioned.
- **Start, stop, re-run.** Start takes a **session template** — criteria, attribute classes, which
  peers to ask, `k` bounds within the pack's passport scope — which is the study brief of today as
  a signed settings document the operator edits; stop cancels the act with a `session.stopped`
  receipt; re-run starts a new session from the same template. The opening act's autostart at
  bootstrap becomes a template flag, off by default on a product deployment.
- **Agent settings** — the model endpoint's host, cloud and build (trust, `officer`), and its base
  path, model name and sampling (`operator`) — are a signed settings document. The API key stays
  in `credentials.modelApiKey` of the Secret, is never on screen beyond "set / not set", and is
  never in a receipt, a bundle or an export.
- **Data sources.** The operator binds the records source (the MCP URL, which is loopback for the
  bundled `records-mcp` and may be another in-Pod or in-namespace address), the dataset id, and the
  **synthetic / real** flag, as a signed settings document with a `source.bound` receipt. The
  attribute classes are Cedar entities of the signed set, so they are shown here read-only and
  edited in the boundary editor by an officer. The `SYNTHETIC DATA` marker on screen follows the
  flag; a source marked real is permissible only because the board is behind the login (item 1).

### 8. The boundary editor compiles the sentence to Cedar, and the officer sees the Cedar

- The sentence slots of `boundarySlotsOf` (`packages/boundary/src/boundary-slots.ts`) get their
  inverse, `cedarOfSlots`, in the same package, with a round-trip test (`slotsOf(cedarOf(s)) ≡ s`
  for every committed set). The officer edits the slots, sees the Cedar the sentence compiles to,
  the validation result against the schema on the same `@cedar-policy/cedar-wasm` the engine runs,
  and the meaning hash the set would have — before applying. An officer who wants to may edit the
  Cedar text directly; it goes through the same validation and the same apply.
- **Apply** is one transaction on the node: validate, sign the manifest with the organization key,
  write the version to the state volume, reload the engine, write `boundary.applied`, and only
  then answer. A failure anywhere leaves the previous set applied and says what failed.
- Change history is the receipts, rendered as a list of versions with actor, time, sentence before
  and after, and the meaning hash — the same source the Receipts screen reads, so the two cannot
  disagree.

## Alternatives considered

- **Keep out-of-band officer signatures and make the console a signing client (WebCrypto key in
  the browser, or a hardware token).** Honest and strong, and nobody can use it: the key lives on
  one laptop, there is no recovery, and every officer needs a ceremony. Kept as the import path for
  organizations that want it. Rejected as the primary path.
- **Make the identity component optional ("bring your own OIDC issuer").** One listing version,
  two digests (Context fact 4); and two verification paths in the node. Rejected in favour of
  brokering through the bundled Keycloak.
- **Persist the organization key in the pack Secret.** Then the officer holds the private key
  again, in a document that is uploaded through a form, and "held inside the enclave" is false.
  Rejected; the Secret holds the wrapping key, not the key.
- **Seal the key to the TEE.** There is no sealing API on the platform; the vault profile
  (`swarm-cloud/docs/specs/tacra-vault-profile.md`) is a specification, not a service. The
  Secret-derived wrapping key is the available binding, and it is the deployer's Secret that the
  platform seals. Revisit when the platform offers sealing.
- **Write applied state back to the Secret through the marketplace `reconfigure` API.** Needs a
  cloud API token in the pack, couples the node to the marketplace's API and turns every change
  into a redeploy. Rejected; the export covers the durability the API would have bought.
- **Keycloak with its dev-file database on the volume.** Keycloak documents it as not for
  production; it would also make "a real operator product" false on the first slide. PostgreSQL in
  the same component, with the measured heap cap from the analyst chart. Accepted cost: memory.
- **Record refused console actions as receipts.** The bundle is public; failed sign-ins with
  usernames in it is a leak. Logged, not receipted.
- **Re-decide a running session when the boundary changes.** Replay-hostile and surprising to the
  peer; a session is a sequence of decisions each under a named set. Rejected.
- **Let the console pin a cloud root.** Needs the BUSL-1.1 WASM in the node image, which ADR-008
  confines to `pin-root` and `verify`. Import of a CLI-produced pinned root instead.

## Consequences

- **Threat model delta (ADR-008).** New adversary: whoever holds an officer token — a compromised
  identity provider, a phished officer, a brokered provider's administrator. Mitigations: OTP on
  the role by default; every change a signed, named, timestamped receipt with the token archived;
  peers' approved digests still bound what code the organization runs, so a boundary change cannot
  change the code. Residual: a provider compromise is a boundary compromise for that organization,
  stated. The cloud operator with disk access can destroy state and cannot forge it; with the
  Secret as well they can do what the deployer can, which is today's position too. `verify` proves
  the authorization chain and not the person.
- **Receipts.** Eight new span names and the `actor.*` / `token.*` attributes (ADR-006 amended);
  the bundle gains `authorizations/`; `verify` gains one step. The receipt format is otherwise
  unchanged.
- **Schemas.** `identity.json` gains `organization` and `previousKeys`; `HandshakeHello` gains
  `sessionId`; new settings documents in `packages/schemas` (session template, agent settings,
  data source); all versioned and parsed both ways as today.
- **Chart and listing.** New component in the same chart: Keycloak, PostgreSQL, the bootstrap
  Job, two PersistentVolumeClaims and a third Ingress host; new parameters `identityHostname`
  (immutable), `firstOfficer*` (sensitive), and `credentials.stateKey` in the pack; `sessionId`
  leaves the Pod spec. A new listing version, a new evidence digest, and `listing/tests/run.sh`
  gains the invariants: the identity hostname and the issuer URL reach the containers through the
  excluded ConfigMap, the first officer and every password through a Secret mounted whole, the
  realm JSON identical across renders. `resources.min` grows by Keycloak's 2Gi and PostgreSQL's.
- **ADR-003 item 6 and ADR-007 item 6 amended:** "signed by the privacy officer" becomes "signed by
  the organization key on an officer's authenticated request, or by an officer key out of band and
  imported". ADR-009's board-hostname consequence is closed by the login.
  `docs/product-surface-contract.md` rule 2 is superseded when stage 2 lands; the contract document
  is rewritten then, by the Developer, to the endpoints this ADR implies.
- **Stand.** The five recording deployments are redeployed on the new listing version in stage 3
  with a first officer each; the walkthrough v3 configures an organization on camera.
- **Platform follow-ups filed by the CTO:** a durable volume class that survives a VM boot; a
  sealing primitive for workload keys. Neither blocks this epic.

## Open questions

| # | Question | Owner | Needed by |
|---|---|---|---|
| O1 | Which StorageClasses the recording clouds offer and whether any is backed by something other than the state disk | DevOps, stage 1 | before stage 2 persistence work |
| O2 | Keycloak and PostgreSQL resource floor on the recording clouds against the spaces' LimitRange; whether the current clouds have the capacity for five deployments of the new version | DevOps, stage 1 | stage 3 |
| O3 | The editing flows' UX: sentence editor with Cedar beside it, apply with confirmation, peers screen with evidence inspection, session template, data sources, organization settings, login and role-aware navigation | Design Engineer, stage 1 | stage 2 start |
| O4 | OIDC client library for Next.js 15 (openid-client v6 with an encrypted cookie session, or Auth.js with the Keycloak provider): the Developer chooses in stage 2 against the constraints of item 1 and records the choice in the PR | Developer, stage 2 | — |
| O5 | Whether `sessionId` in `HandshakeHello` is accepted by a 0.1.8 peer (it is `.strict()` today) and therefore whether a mixed-version stand needs the fallback to the fixed id for one release | Developer, stage 2 | before the stage-3 redeploy |
