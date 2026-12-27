# ADR-003: Boundary model — Cedar schema, AuthZEN request, dual evaluation, policy signing

Status: proposed (SUP-1238). Date: 2026-12-27. Depends on SUP-1240 for engine facts.

## Context

A clinic's lawyer writes "release aggregates only when the sample is at least 10 people" and the
same rule must be evaluated identically by two independent nodes, with a verifiable record of
which policy decided. The decision must be fail-closed and reproducible offline by `verify`.

## Decision

1. **Schema** (`packages/boundary/schema.cedarschema`, namespace `Cohort`): entities
   `Organization { trustDomain }`, `Agent in [Organization] { role, deploymentDigest }`,
   `AttributeClass { sensitivity }`, `Dataset in [Organization] { attributeClasses: Set<String>,
   synthetic: Bool }`; actions `Exchange`, `RunPsi` (principal `Agent`, resource `Dataset`) and
   `Delegate` (principal `Agent`, resource `Agent`); one common context type `ExchangeContext`
   with `outputKind`, `minSampleSize`, `roundingWidth`, `attributeClasses`, `rawRecords`,
   `freeText`, `purpose`, `passportDepth`, `passportKMax`.
2. **The exchange request is context, not an entity.** Entities are slow-changing facts from the
   organization pack (own datasets and attribute classes; approved peers with trust domain and
   digest). The request is per handshake and is hashed, not stored as an entity.
3. **AuthZEN shape** on the wire: `{subject: {type: "agent", id: <SPIFFE ID>}, action: {name},
   resource: {type: "dataset", id}, context: ExchangeContext}` → Cedar `{principal, action,
   resource, context}` by a mechanical mapping. Response: AuthZEN `{decision, context:
   {reason_admin: {cedar: diagnostics}}}`. `exchangeHash = sha256(JCS(request))`.
4. **Dual evaluation**: the requester evaluates the canonical request against its own policy
   set before sending; the responder evaluates on receipt. A responder may return one
   counter-proposal moving only `minSampleSize` and `roundingWidth` upward; the requester
   evaluates it once. Any engine error, validation failure or missing entity is a Deny. ADMITTED
   requires a Permit on both sides for the same canonical request.
5. **Policy set** = directory with `schema.cedarschema`, `*.cedar`, `entities.json`,
   `policy-set.json` (version, author, approvedBy, approvedAt, every file with its sha256),
   `policy-set.sig` (JWS ES256 by the privacy officer over `JCS(policy-set.json)`).
   `policySetHash = sha256(JCS(policy-set.json))`. The officer's public key is in the pack; the
   node refuses to start on a missing or invalid signature and emits `policy.loaded` as its first
   receipt. Hash and signer travel in every handshake hello, passport and receipt.
6. **Policy outside the digest.** The policy set is in the organization Secret, so the five
   deployments share one digest; the attested code states which policy it loaded in a signed
   receipt. Platform attests code; code attests configuration.
7. **Storyboard policies.** Clinic: permit `Exchange` on `clinic-records` for `aggregate|range`
   when `minSampleSize >= 10` and requested attribute classes ⊆ the dataset's; forbid when
   `rawRecords`; forbid when `freeText`. Lab B: same with `>= 50`. Pharma's passport carries
   `kMax: 20`, so Lab B's counter-proposal at 50 has no permit on the Clinic side: DECLINED, and
   the on-screen engine line is Lab B's `no matching permit` for the initial proposal.

## Alternatives considered

- **Exchange request as a Cedar entity.** Would let policies reference it by id, but entities are
  meant to be stable; a per-handshake entity complicates replay and bloats the entity store.
  Context is what Cedar provides for request-time facts. Rejected.
- **Negotiation loop until agreement.** More ADMITTEDs, but non-deterministic length and a
  temptation to drift toward the weakest policy. One counter-proposal keeps the protocol
  replayable and the DECLINED scene honest. Rejected beyond one round.
- **Signature by the node's key instead of a human key.** Then the policy is just configuration
  the deployer chose. The video's claim is that humans set the boundary, so the signer is a
  human-held key. Rejected.
- **Policy set inside the evidence digest** (ConfigMap). Then each organization has its own
  digest and "approved digest" becomes "approved deployment", which no longer maps to a listing
  version the marketplace gate understands. Rejected; see decision 6.
- **OPA/Rego** (which the platform's pull-attestation gatekeeper uses). Not what the storyboard
  names, and Cedar's typed schema and validation give the lawyer-readable form. Rejected.

## Consequences

- SUP-1240 must confirm: cedar-wasm 4.16.0 validates this schema, returns diagnostics with policy
  ids, and produces identical decisions on two machines; the hash of the directory is stable.
- `verify` re-evaluates every recorded request with the recorded policy set and expects the
  recorded decision; a mismatch is a FAILED line.
- Officer keys are demo keys for the video; the question of a real organizational PKI for officer
  signatures is explicitly out of scope and said so in ADR-008.
- The counter-proposal rule means the Cedar context needs `passportKMax`; the passport (ADR-005)
  therefore has to exist before DECLINED can be shown exactly as storyboarded. Stage 2 can show
  DECLINED with `kMax` as a pack constant and switch to the passport value in stage 3.
