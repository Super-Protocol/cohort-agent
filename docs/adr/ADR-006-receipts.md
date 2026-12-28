# ADR-006: Receipts — signed OpenTelemetry spans, evidence binding, bundle, verify

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

Every step of a session must be recorded in a format a customer opens with their APM tool and a
regulator checks without us, signed inside the attested workload, and bound to the node's
Deployment Evidence so a third party can tell which code produced it. The storyboard's last scene
is `verify` over a folder of receipts printing VERIFIED in about a second.

Two facts from review: in OTLP JSON `resource` and `scope` live outside the span, so a signature
over the span object alone would not cover Resource attributes; and
`SpanProcessor.onEnd(span): void` is synchronous while WebCrypto signing is not.

## Decision

1. **Standard SDK**: `@opentelemetry/sdk-node` tracer. Spans and attributes are the only record;
   there is no parallel log format. The OTLP file on disk is untouched standard OTLP.
2. **Signing**: a `SpanProcessor` enqueues on `onEnd`; a signing worker serialises the object
   `{ resource, scope, span }` — the span's OTLP JSON form **with** its Resource and
   InstrumentationScope — canonicalises it (JCS) and signs it ES256 with the **receipt key**
   generated inside the workload at start (WebCrypto, non-extractable) and listed in
   `identity.json`. Signatures are stored beside the spans as `{spanId, jws}` lines.
   `forceFlush()` and `shutdown()` drain the queue; a session is not closed until the flush has
   completed, so `handshake.outcome` is never written unsigned.
3. **Binding to Deployment Evidence**: receipt key → `identity.json` → served on the hostname whose
   TLS leaf is in the node's evidence → observed and recorded by the peer in its signed
   `handshake.peer.identity` span (`peer.identity_hash`, `peer.receipt_key_kid`,
   `peer.evidence_digest`, `peer.tls_fingerprint`). Resource attributes on every span:
   `cohort.session_id`, `cohort.node.spiffe_id`, `cohort.node.evidence_digest`,
   `cohort.node.cloud_build`, `cohort.node.evidence_host` — inside the signature by decision 2.
   The host is listed because the binding above is a statement about a hostname: a receipt that
   names it can be checked against `identity.json` without deriving the host from the trust domain
   (SUP-1244).
4. **Attributes** per step are fixed in `docs/architecture.md` section 7; they are under `cohort.*`
   and contain hashes, ids, decisions and ranges — never text, never records. The local agent's
   four spans (`agent.plan`, `agent.tool.call`, `agent.model.call`, `agent.conclusion`, SUP-1248)
   follow the same rule and are written by the agent rather than by the client that reached a tool
   or an endpoint: reading a note is a step of a run, so the run accounts for it whatever
   transport served it. `agent.conclusion` records **neither the cohort count nor a bucket of
   it**, only whether it cleared the floor the organization's policy set delegates: a bucket needs
   the admitted width, which the responder does not hold until the passport carries it (SUP-1247),
   and a grid of the node's own choosing could be finer than the bucket that crossed and so
   disclose more than the message beside it.
5. **Bundle layout** (`receipts/<session-id>/`): `manifest.json`; `spans/<node>.otlp.json`;
   `signatures/<node>.jsonl`; `identity/<node>.json`; `evidence/<node>.bundle.json` and
   `evidence/<node>.tls-leaf.pem` as fetched at session time; `trust/<cloud>.root.pem` and
   `trust/<cloud>.root-quote.json` (pin-time verdict and the collateral used);
   `trust/<org>.approved-digests.json` (the pack's approved list, officer-signed);
   `policies/<org>/…` with `policy-set.sig`; `requests/<exchangeHash>.json` (the canonical AuthZEN
   request, including the requester's pre-send evaluation and the counter-proposal);
   `entities/<org>/<exchangeHash>.json` (the entity set that organization evaluated with);
   `handshake/<peer>.prove.jws`; `messages/<hash>.json`; `tokens/<jti>.jwt`. Each node writes its
   own part; the recording host merges them by session id. Everything is covered by the manifest.
6. **`verify <dir>`** steps, each printed as one line, each failing closed:
   1. manifest hashes match every file;
   2. for every node: evidence bundle JWS verifies, chain terminates in a root in `trust/`, the
      root's embedded TEE quote verifies from the cached collateral in `root-quote.json`
      (`@super-protocol/attestation-wasm`), `certFingerprint` equals the stored TLS leaf's
      fingerprint, `issuedAt` within the session window, signer binding is hardware-bound for
      every Cohort Agent node, `evidenceDigest` is in `approved-digests.json` of the organization
      that admitted it for that cloud build;
   3. `identity.json` signature verifies with its own receipt key, and a peer's signed
      `handshake.peer.identity` span attests it was served on that host with that fingerprint
      (printed as "attested by observation of <peer>");
   4. every span signature verifies over `{resource, scope, span}` with the receipt key of its node;
   5. every `handshake.policy.evaluate` span is replayed with cedar-wasm from
      `requests/<exchangeHash>.json` and `entities/<org>/<exchangeHash>.json` against the policy
      set whose meaning hash it names, and the decision and matching policy ids agree;
   6. every passport chain verifies and narrows monotonically; the last link's `cnf.jkt` matches
      the key that signed the stored `handshake/<peer>.prove.jws`;
   7. every `egress.message` span's hash matches a stored message that validates against its schema
      and respects `k` and width;
   8. `psi.run` result hashes match the `CohortResult` provenance. `verify` compares the two
      values and does not recompute either: the hash commits to the cardinality under a 32-byte
      per-session salt the node never publishes, because an unsalted hash over a small count and
      two values the bundle already carries could be inverted by trying every count — which is
      the number `k` and the rounding exist to withhold (SUP-1246);
   9. `agent.model.call` spans: endpoint evidence verified against its pinned root and approved
      digest; the signer binding is printed (`model endpoint signer: not hardware-bound` today);
   10. the three outcomes for Lab A, Lab B and Lab C are present with their reasons.
   Then `VERIFIED` or `FAILED`, plus a "not proven" section for anything the bundle lacks. With
   collateral cached it runs in about a second; Cedar replay is milliseconds (measured, SUP-1240),
   the root quote check is what needs the collateral.

## Alternatives considered

- **Custom JSON log signed per line.** Simpler, but not OpenTelemetry, and the storyboard's
  claim is that the customer's APM reads it. Rejected.
- **Signing the span object alone.** Leaves Resource attributes — the node binding — outside the
  signature. Rejected; `{resource, scope, span}`.
- **Signing at the exporter (whole batch).** A single span could not be verified alone and
  partial bundles would be unverifiable. Per-span signatures. Rejected.
- **Receipt key = identity key.** One key fewer, but a compromise of the long-lived A2A identity
  would also forge history, and key separation is cheap. Two keys. Rejected.
- **`verify` takes the approved set as an argument** instead of carrying it in the bundle. Then
  the bundle is not self-contained and the QR-code promise is weaker. Rejected; the officer-signed
  list travels in `trust/`.
- **Hash-chained spans (tamper-evident log).** Adds ordering proofs the storyboard does not need
  and complicates multi-node merge. Deferred.
- **Platform-signed receipts.** Would bind to measured hardware directly, but requires a platform
  change. Deferred to the node-local attestation API upgrade path.

## Consequences

- `verify` carries its own copy of the Cedar engine, the PSI result-hash rule and the schemas; it
  is a consumer of `packages/boundary`, `egress`, `passport`, `receipts`, `schemas`.
- `pin-root` must cache the collateral into the pack, or the last scene has a network wait.
- The recorded session bundle is publishable: it contains hashes, ranges and public documents only.
- A fixture bundle lives in the repository and `verify` runs over it in CI (ADR-007).
- Implemented in SUP-1250, with four points the implementation had to settle (architecture 7.1
  carries the detail):
  - **A verdict is about checks that ran.** `verify` separates `ok`, `failed` and `not proven`, and
    answers FAILED only for the middle one. An offline run over a complete bundle is VERIFIED with a
    "not proven" section naming the clauses that need Intel's collateral, the measurement registry
    and MAA — which is the state the storyboard's last scene is in, and saying VERIFIED there is not
    a claim about those clauses because they are printed. Exit codes: 0 VERIFIED, 1 FAILED, 2 the
    command could not run.
  - **The bundle leaves the Pod through the gate** at
    `/.well-known/cohort-agent/receipts/<session-id>/`, unauthenticated, and `verify --from` points
    at hostnames (CTO decision on SUP-1269; architecture 7.1a).
  - **A root in `trust/` is used only if an officer-signed trust section in the same bundle pins its
    fingerprint.** Otherwise "verified against the root that came with the bundle" would be a
    sentence this tool could say.
  - **Each probe of the counter-proposal search carries its own archived request.** ADR-003 item 4
    makes every probe a real evaluation with its own receipt and its own exchange hash, so a bundle
    without them has spans `verify` cannot replay.
