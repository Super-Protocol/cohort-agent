# ADR-006: Receipts — signed OpenTelemetry spans, evidence binding, bundle, verify

Status: proposed (SUP-1238). Date: 2026-12-27.

## Context

Every step of a session must be recorded in a format a customer opens with their APM tool and a
regulator checks without us, signed inside the attested workload, and bound to the node's
Deployment Evidence so a third party can tell which code produced it. The storyboard's last scene
is `verify` over a folder of receipts printing VERIFIED in about a second.

## Decision

1. **Standard SDK**: `@opentelemetry/sdk-node` tracer. Spans and attributes are the only record;
   there is no parallel log format.
2. **Signing**: a `SpanProcessor` that, on `onEnd`, serialises the span to OTLP JSON, canonicalises
   it (JCS), and signs it ES256 with the **receipt key** generated inside the workload at start
   (WebCrypto, non-extractable) and listed in `identity.json`. Signatures are stored beside the
   spans as `{spanId, jws}` lines. The OTLP file is untouched standard OTLP, so any OTLP consumer
   reads it.
3. **Binding to Deployment Evidence**: receipt key → `identity.json` → served on the hostname whose
   TLS leaf is in the node's evidence → observed and recorded by the peer in its signed
   `handshake.peer.identity` span (`peer.identity_hash`, `peer.receipt_key_kid`,
   `peer.evidence_digest`, `peer.tls_fingerprint`). Every span also carries
   `cohort.node.evidence_digest` and `cohort.node.spiffe_id`.
4. **Attributes** per step are fixed in `docs/architecture.md` section 7; they are under `cohort.*`
   and contain hashes, ids, decisions and ranges — never text, never records.
5. **Bundle layout** (`receipts/<session-id>/`): `manifest.json`; `spans/<node>.otlp.json`;
   `signatures/<node>.jsonl`; `identity/<node>.json`; `evidence/<node>.bundle.json` and
   `evidence/<node>.tls-leaf.pem` as fetched at session time; `trust/<cloud>.root.pem` with the
   pin-time quote verdict; `policies/<org>/…` with `policy-set.sig`; `messages/<hash>.json`;
   `tokens/<jti>.jwt`. Each node writes its own part; the recording host merges them by session id.
6. **`verify <dir>`** steps, each printed as one line, each failing closed:
   1. manifest hashes match every file;
   2. for every node: evidence bundle JWS verifies, chain terminates in a root in `trust/`, root's
      embedded TEE quote verifies (`@super-protocol/attestation-wasm`), `certFingerprint` equals
      the stored TLS leaf's fingerprint, `issuedAt` within the session window, signer binding is
      hardware-bound, `evidenceDigest` is in the approved set of the policy that admitted it;
   3. `identity.json` signature verifies with its own receipt key, and a peer's signed
      `handshake.peer.identity` span attests it was served on that host with that fingerprint;
   4. every span signature verifies with the receipt key of its node;
   5. every `handshake.policy.evaluate` span is replayed with cedar-wasm against the policy set in
      `policies/` whose hash it names, and the decision and matching policy ids agree;
   6. every passport chain verifies and narrows monotonically; `cnf.jkt` matches the handshake proof;
   7. every `egress.message` span's hash matches a stored message that validates against its schema
      and respects `k` and width;
   8. `psi.run` result hashes match the `CohortResult` provenance;
   9. the three outcomes for Lab A, Lab B and Lab C are present with their reasons.
   Then `VERIFIED` or `FAILED`, plus a "not proven" section for anything the bundle lacks.

## Alternatives considered

- **Custom JSON log signed per line.** Simpler, but not OpenTelemetry, and the storyboard's
  claim is that the customer's APM reads it. Rejected.
- **Signing at the exporter (whole batch).** Fewer signatures, but a single span could not be
  verified alone and partial bundles would be unverifiable. Per-span signatures. Rejected.
- **Receipt key = identity key.** One key fewer, but a compromise of the long-lived A2A identity
  would also forge history, and key separation is cheap. Two keys. Rejected.
- **Hash-chained spans (tamper-evident log).** Adds ordering proofs the storyboard does not need
  and complicates multi-node merge. Can be added later without changing the format. Deferred.
- **Platform-signed receipts** (the cloud API signs on the node's behalf). Would bind to measured
  hardware directly, but requires a platform change and a new API; the publication binding is
  sufficient for the claims made. Deferred to the node-local attestation API upgrade path.

## Consequences

- `verify` carries its own copy of the Cedar engine, the PSI result-hash rule and the schemas; it
  is a consumer of `packages/boundary`, `egress`, `passport`, `receipts`, `schemas`.
- Offline root quote verification needs the collateral available at verification time; `verify`
  prints the verdict and the collateral source, and a network-less run says "not proven" rather
  than failing.
- The recorded session bundle is publishable: it contains hashes, ranges and public documents only.
- A fixture bundle lives in the repository and `verify` runs over it in CI (ADR-007).
