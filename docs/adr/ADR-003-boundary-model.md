# ADR-003: Boundary model — Cedar schema, AuthZEN request, dual evaluation, policy signing

Status: accepted after review (SUP-1238). Date: 2026-12-27. Engine facts measured in SUP-1240 on
`@cedar-policy/cedar-wasm` 4.16.0 (Cedar language 4.7).

Amended by [ADR-010](ADR-010-operator-console-auth-and-applied-boundary.md) (SUP-1375): item 6's officer
signature becomes the organization key the node holds inside the workload, signing on an officer's
OIDC-authenticated request, with the authorization archived beside the receipt; the out-of-band
officer key remains as an import path.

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
   because replay needs it.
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
