# ADR-003: Boundary model — Cedar schema, AuthZEN request, dual evaluation, policy signing

Status: accepted after review (SUP-1238). Date: 2026-12-27. Engine facts measured in SUP-1240 on
`@cedar-policy/cedar-wasm` 4.16.0 (Cedar language 4.7).

## Context

A clinic's lawyer writes "release aggregates only when the sample is at least 10 people" and the
same rule must be evaluated identically by two independent nodes, with a verifiable record of
which policy decided. The decision must be fail-closed and reproducible offline by `verify`.

Two engine facts from the spike shaped the revision: Clinic's three storyboard policies alone
**permit** `minSampleSize: 50` (50 ≥ 10), so nothing in them refuses Lab B's counter-proposal; and
a principal absent from the entity store evaluates as an entity with no attributes, so a policy
set that never dereferences `principal.*` **allows** a request from an unknown principal.

## Decision

1. **Schema** (`packages/boundary/schema.cedarschema`, namespace `Cohort`): entities
   `Organization { trustDomain }`, `Agent in [Organization] { role, deploymentDigest }`,
   `AttributeClass { sensitivity }`, `Dataset in [Organization] { attributeClasses: Set<String>,
   synthetic: Bool }`; actions `Exchange`, `RunPsi` (principal `Agent`, resource `Dataset`) and
   `Delegate` (principal `Agent`, resource `Agent`); one common context type `ExchangeContext`
   with `outputKind`, `minSampleSize`, `roundingWidth`, `attributeClasses`, `rawRecords`,
   `freeText`, `purpose`, `passportDepth`, `passportKMin`, `passportKMax`. Validates clean on
   cedar-wasm 4.16.0, unconstrained `forbid`s included.
2. **The exchange request is context, not an entity.** Entities are slow-changing facts from the
   organization pack (own datasets and attribute classes; approved peers with trust domain and
   digest). The `Agent` principal is the stable id `spiffe://<td>/cohort-agent/<role>/<digest12>`,
   derivable from the pack, so it is always in the store; the per-process instance is not part of
   it (ADR-005). The entity set used for each evaluation is snapshotted into the bundle anyway,
   because replay needs it. **Amended by SUP-1428**: the agents are now *derived* from the approved
   digests at load time rather than restated in `entities.json`, and the set a decision is taken
   against is the signed store plus those agents — see the amendment below.
3. **AuthZEN shape** on the wire: `{subject: {type: "agent", id: <stable SPIFFE ID>, properties:
   {instance}}, action: {name}, resource: {type: "dataset", id}, context: ExchangeContext}`.
   Mapping to Cedar is a **closed, versioned table** — `{exchange → Cohort::Action::"Exchange",
   run-psi → "RunPsi", delegate → "Delegate"}` and `{agent → Cohort::Agent, dataset →
   Cohort::Dataset}` — and an unknown name is an error. Not a case transform: `exchangeHash` is
   over the AuthZEN JSON, so a mapping slip would not move the hash both sides compare. Response:
   AuthZEN `{decision, context: {reason_admin: {cedar: diagnostics}}}`.
   `exchangeHash = sha256(JCS(request))`.
4. **Dual evaluation, fail-closed in application code.** The requester evaluates the canonical
   request against its own set before sending; the responder evaluates on receipt. One
   counter-proposal is allowed (only `minSampleSize` and `roundingWidth`, only upward); the
   requester evaluates it once. Before the engine, `packages/boundary` checks request schema,
   principal and resource presence in the entity set, and known action and types; after the
   engine it refuses when `diagnostics.errors` is non-empty. Any of those is an **ERROR** outcome
   with a receipt, never DECLINED — a configuration bug must not appear on screen as a privacy
   decision (the spike's `engine.mjs` behaves this way and is adopted). Only a genuine engine
   Deny is DECLINED. ADMITTED requires Permit on both sides for the same canonical request.
5. **Passport scope as policy.** Every organization's set carries
   `within-passport-ceiling: forbid when context.minSampleSize > context.passportKMax` and
   `within-passport-floor: forbid when context.minSampleSize < context.passportKMin`. The
   passport's `scope.kMin` / `scope.kMax` populate those context fields.
6. **Policy set** = directory with `schema.cedarschema`, `*.cedar`, `entities.json`,
   `policy-set.json` (version, author, approvedBy, approvedAt, `cedarLangVersion`, every file with
   sha256, `meaningHash`), `policy-set.sig` (JWS ES256 by the privacy officer over
   `JCS(policy-set.json)`). Two hashes: the officer signs the **file manifest**; `policy.hash` in
   handshakes, passports and receipts is the **meaning hash** — SHA-256 over JCS of the policy AST,
   the schema JSON and `cedarLangVersion` — so formatting, comments and CRLF do not move it and the
   engine language version is covered. The node refuses to start on a bad signature or a
   `meaningHash` mismatch and emits `policy.loaded` as its first receipt.
7. **Policy outside the digest.** The policy set is in the organization Secret, so deployments
   in one cloud share one digest per listing version; the attested code states which policy it
   loaded in a signed receipt. Platform attests code; code attests configuration.
8. **Storyboard policies.** Clinic: permit `Exchange` on `clinic-records` for `aggregate|range`
   when `minSampleSize >= 10` and requested attribute classes ⊆ the dataset's; permit `RunPsi` on
   the same dataset for `psi-cardinality` under the same floor and classes (`clinic-psi-run`, added
   in SUP-1274, so that running the protocol is a decision and not a caller's assertion); forbid
   `rawRecords`; forbid `freeText`; plus the two passport forbids. Lab B: same with `>= 50`. Pharma's passport
   carries `kMax: 20`. Leg 1: Clinic proposes 10, Lab B's engine returns no matching permit (the
   on-screen line). Leg 2: Lab B counters with 50, Clinic's engine forbids through
   `within-passport-ceiling`, diagnostics name it. DECLINED on both legs is an engine decision.

## Amendment: the agents are derived from the approved digests (SUP-1428, 2027-01-01)

Item 2 said the `Agent` principal is "derivable from the pack, so it is always in the store". It was
derivable and it was not derived: `trust.approvedDigests` and the agent entities of `entities.json`
were two statements about the same version inside one officer-signed pack, and nothing held them
together except the checks SUP-1417 added. A listing re-pin moved the first and left the second, and
every exchange on the recording stand was refused at the Cedar pre-check as a principal nobody had
described — after the four attestation checks had passed. The same seam the other way round made the
console's *approve a version* inert: an approval moves the applied trust section and never the
signed entity store, so the approved peer passed the digest check and was then an unknown principal
until somebody re-signed a store out of band.

1. **The evaluated set.** The entity set a decision is taken against is the **signed store plus the
   agents derived from the trust in force**. The node synthesizes one `Cohort::Agent` per approved
   `(hostname, digest)` — from the pack's signed trust section and from every applied approval
   generation — and its own from `boundary.evidenceDigest`, which is the version it *runs* and may
   deliberately differ from its own entry in the approvals (Laboratory C of the storyboard attests a
   version its own pack does not approve). The id is `agentSpiffeId`'s, the `deploymentDigest` is the
   approval's, the Cedar parent is the `Cohort::Organization` entry of that trust domain, and the
   `role` is the officer's word about that host. The bundle snapshots the evaluated set exactly as
   before and its hash is what receipts record, so a replay still has the facts.

2. **What the signed store keeps** is what only the officer can say and what does not move when a
   listing is re-pinned: one `Cohort::Organization` per approved trust domain, the datasets and the
   attribute classes. **No agent entities.**

3. **The role is in the trust section**, not in the entity store: `trust.boundary.role` for this
   deployment, where it has always been, and `trust.peers[].role` for each peer — the officer's own
   statement about who its peers are, under the same signature, and never a peer's word about itself
   (SUP-1352). It is optional, because a pack signed before it existed carries none and such a pack
   still verifies and still runs; no policy dereferences `principal.role`, so its absence costs a
   label on a screen and never a decision, and `peerRoleOf` answers `undefined` for it.

   A role is set when a peer is **added** and has no edit path, so a host's role is the same in every
   applied generation that names it at all — which is what lets `verify` read the roles off the final
   published generation while reading the digests off every one of them. An apply that could edit a
   role would have to carry the roles per generation beside the digests.

   It is **not** an attribute of `Cohort::Organization`, which is where this amendment first put it.
   Item 1 of this ADR is the canonical schema and the schema is hashed into the **meaning hash**, so
   adding an attribute to it would move the meaning hash of every set, re-sign every pack, and —
   because `loadPolicySet` holds an archived `schema.cedarschema` byte-identical to the one the
   build evaluates against — make every published recording unverifiable by any later build. A
   recording that verifies forever is the product's claim; the role's location is not.

4. **Approve and revoke take effect** at the next handshake and survive a restart with no re-signed
   store. The peers apply path puts the section in force and revises the derived agents in the same
   breath, with no `await` between them. Revoking the last approved digest of a hostname removes its
   agent, so its next handshake reaches the digest stage and is BLOCKED there — no new outcome and
   no new stage (ADR-010 §4.2). A re-pin that moves every digest needs a new pack and **no**
   re-signed policy set.

5. **What `verify` adds.** Because the agents are derived, the snapshot in the bundle is the only
   place they are written down — and a snapshot is a file the node wrote about its own decision.
   `verify` therefore rebuilds the evaluated set from the two documents somebody signed: the signed
   entity store inside the archived policy set, under the officer's file manifest, and the trust
   section, under the officer's signature or an unbroken chain back to it. The comparison is **entity
   by entity and byte for byte over the canonical form**, never by id: an entity added to a snapshot,
   one taken out of it, and one whose id is the signed store's while its attributes are not are all
   FAILED. The third is the case worth naming, because the first two are the obvious ones — a dataset
   whose `attributeClasses` were widened is how a replay could be made to agree with the release of a
   class the officer never declared, and the permits read
   `resource.attributeClasses.containsAll(context.attributeClasses)`. The receipt's `entities.hash`
   already pins the snapshot to the decision, but the node wrote both halves of that pair; this step
   answers the other question, which is whether the facts came from a document somebody else signed.
   **Every published set that answers to the receipt's meaning hash is tried**, not the first the
   bundle lists: the `classes` slot compiles into `entities.json` rather than into the policies, so a
   classes-only apply leaves two generations of one meaning hash with two different stores (SUP-1412),
   and a rollback leaves two more under two signers (ADR-010 §3.6). The approvals are every generation
   the bundle publishes rather than the one in force at the end: a decision taken before an officer
   revoked a version was taken against the agent that version had. An agent the archived set names
   **verbatim** is allowed whatever the trust says — that is a pre-amendment bundle, whose agents are
   inside the officer's file manifest, and those recordings go on verifying.

6. **A changed anchor is a changed origin, entities included.** `OrganizationStateService` compared a
   stored generation 0 with the mounted pack by meaning hash and officer kid only, so a pack
   re-signed with a corrected `entities.json` was not a superseded anchor: on a node with durable
   state it reached no engine until an officer apply rebuilt the generation's entities from the
   anchor's shape, and the five stand nodes each needed one no-op apply to pick up their corrected
   stores (SUP-1417's stand repair). The comparison now includes the signed entity store, so a change
   to the entities the officer still signs — organizations, datasets, attribute classes — is a new
   origin and re-anchors the node with a `state.restored`-class receipt, and the one-apply workaround
   is retired. Derived agents are not in that file and never re-anchor anything, which is the whole
   point of deriving them.

7. **An archive exported before this amendment is refused on import** (ADR-010 §3.7), by name and
   before anything is written: its sets restate the agents of digests their trust section already
   carries, so a generation carrying both statements reaches no engine, and an archive that landed
   on the claim and then failed would be a claim the next start refuses to come up on. The answer is
   an export taken from a deployment running this version.

8. **What is refused, and where.** An approved peer whose organization the signed store does not name
   gets no agent at all, so `tools/make-pack.mjs` refuses to assemble such a pack and the node
   refuses to start on one — the same one question in the two places SUP-1417 put it, through one
   implementation (`approvedWithoutOrganization`). A store that still **names** agents is refused in
   both places too (`signedAgents`), for the same reason and in the same order: `make-pack` is where
   somebody can still regenerate the file and re-sign the set. `PeersApplyService` refuses to *add* such a peer
   for the same reason, so no apply can produce the state the start-up check refuses: an officer
   naming a new organization re-signs the entity store first, which is the order the signature
   implies. What SUP-1417 had to settle for — a warning for peers, a refusal only for this node's own
   agent — was forced by approvals and entity stores being two documents; they are one question now.

## Alternatives considered

- **Exchange request as a Cedar entity.** Would let policies reference it by id, but entities are
  meant to be stable; a per-handshake entity complicates replay and bloats the entity store.
  Context is what Cedar provides for request-time facts. Rejected.
- **Passport ceiling as a check outside Cedar.** Simpler code, but then ADR-008's "the engine
  returned no matching permit" would be false for the counter-proposal leg and `verify` could not
  replay it. Policy is the honest option. Rejected.
- **Treat pre-check failures as Deny.** Fewer outcomes, but a silent Deny is indistinguishable
  from a boundary refusal, and the storyboard would show a bug as a decision. Rejected.
- **Negotiation loop until agreement.** Non-deterministic length and a drift toward the weakest
  policy. One counter-proposal keeps the protocol replayable. Rejected beyond one round.
- **Signature by the node's key instead of a human key.** Then the policy is just configuration
  the deployer chose. The video's claim is that humans set the boundary. Rejected.
- **One hash for both signature and receipts (file bytes).** Breaks `verify` across machines on a
  reformat or a CRLF checkout and does not cover the language version. Rejected; two hashes.
- **Policy set inside the evidence digest** (ConfigMap). Then "approved digest" becomes "approved
  deployment", which no longer maps to a listing version the marketplace gate understands.
  Rejected.
- **OPA/Rego** (the platform's pull-attestation gatekeeper uses it). Not what the storyboard
  names; Cedar's typed schema and validation give the lawyer-readable form. Rejected.

## Consequences

- SUP-1240 answered Q9: schema validates, decisions are deterministic across machines, the
  meaning hash is stable; 189 ms cold start, 2.1 ms per decision, 0.73 ms pre-parsed.
- `packages/boundary` is written to this ADR's names (`Cohort::`); the spike code is throwaway.
- `verify` re-evaluates every recorded request from `requests/<exchangeHash>.json` and
  `entities/<org>/<exchangeHash>.json` with the recorded policy set and expects the recorded
  decision and policy ids; a mismatch is a FAILED line.
- Officer keys are demo keys for the video; a real organizational PKI for officer signatures is
  out of scope (ADR-008).
- Stage 2 can show DECLINED with `passportKMax` set from a pack constant; stage 3 switches it to
  the passport value without changing a policy.
