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

   **The keys are per process and the store is not** (amended by SUP-1430). The identity key and
   the receipt key are generated inside the workload and die with it, which is what binds them to
   this deployment's evidence (ADR-001 item 3) — and since ADR-010 §3 the receipt store lives on a
   `PersistentVolumeClaim`, so one store holds the spans of every process that ever wrote into it.
   A document publishing one receipt key therefore left every earlier lifetime's spans checked
   against a key nobody publishes any more: measured on the recording stand as 340 failures out of
   357, on a store seven Pod lifetimes old (SUP-1417).

   So at the first start after a process ends, the **public** halves it published are kept on the
   sealed claim and published in `identity.json` as `keys.retiredIdentity[]` and
   `keys.retiredReceipt[]`, each entry carrying the `kid`, the public JWK, the `instance` that
   served it and the `retiredAt` of the start that observed the succession. Private halves are
   never kept: a retired key verifies what it signed and signs nothing ever again. A deployment
   with no sealed claim has no history and publishes neither list — its store goes with its Pod, so
   there is nothing for an earlier key to verify, and an empty list would be a claim about a past
   it does not have. The lists are not capped: dropping an entry is a decision to make one
   lifetime's receipts unverifiable, which is the defect itself.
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
   `signatures/<node>.jsonl`; `identity/<node>.json` (what that node publishes about
   itself) and `identity/observed/<node>-<identityHash>.json` (what **another** node
   recorded seeing served there, one file per document observed — the two are
   different claims and one name for both is a merge with no answer, SUP-1424);
   `evidence/<node>.bundle.json` and
   `evidence/<node>.tls-leaf.pem` as the node that **called** it fetched them, and
   `evidence/observed/<node>-<bundleHash>.bundle.json` with its `.tls-leaf.pem` as a **responder**
   fetched them for a caller — two names because the platform re-signs a deployment's evidence
   every 60 s, so two parts that pinned one organization minutes apart hold different bytes of one
   claim and under a single name the merge has no answer, the same contest the observed identity
   documents above settle (SUP-1453); `trust/<cloud>.root.pem` and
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
      (printed as "attested by observation of <peer>"). An archived observation of an **earlier
      lifetime's** document (`identity/observed/`, SUP-1424) is accepted on the same terms plus
      one: its receipt key has to be one the host publishes now, in force or retired, because the
      file itself is an unsigned claim a peer made about another deployment (SUP-1430). An
      observation recorded in that lifetime is then checked against the document it was made
      against;
   4. every span signature verifies over `{resource, scope, span}`, its signer resolved by `kid`
      across the receipt key in force and `keys.retiredReceipt[]` of the node whose part carries
      it (SUP-1430). A `kid` in neither list is still a span signed by a key the deployment does
      not publish;
   5. every `handshake.policy.evaluate` span is replayed with cedar-wasm from
      `requests/<exchangeHash>.json` and `entities/<org>/<exchangeHash>.json` against the policy
      set whose meaning hash it names, and the decision and matching policy ids agree;
   6. every passport chain verifies and narrows monotonically; the last link's `cnf.jkt` matches
      the key that signed the stored `handshake/<peer>.prove.jws`, **where the bundle records the
      chain being presented** — an acceptance, or a refusal, which the callee writes at the prove
      round after it has archived the caller's proof. A chain with no such record is not held to a
      proof: the requester mints the passport for the round before the hello, `HandshakeHello`
      carries only the exchange hash, and the request body travels with `HandshakeProve`, which is
      signed only after the callee answers that hello with a challenge — so a leg turned away before
      the prove round leaves the minted chain archived and no proof of it anywhere, in this bundle
      or any other. A chain a retry superseded before it was presented, and one the bundle says
      nothing about, are that case; the absence is reported as a clause the bundle cannot reach,
      counted on one line, and the chain is still verified, still held to narrowing, and still
      judged at the instant the bundle names (SUP-1450). A proof's signer and a link's
      issuer are resolved across the identity key in force and `keys.retiredIdentity[]`: a
      deployment's `instance` segment comes from its chart (`listing/chart/values.yaml`) and is the
      same across every Pod of it, so the SVID does not name a lifetime and the `kid` does
      (SUP-1430). ADR-005 item 1 describes that segment as per-process, and a Helm-deployed node's
      is not — the disagreement is real, it is **not** settled here, and whether the instance should
      become per-process is SUP-1436. Reading by `kid` is correct either way, which is why this step
      does not wait on it. A chain is judged **at the instant a node accepted it** — the last
      `passport.verify` span naming its leaf, carrying the leaf's exchange hash and
      `narrowing.ok` — and not at the end of the session window: a link lives fifteen minutes, and
      a session an operator stops by hand is open for longer than that, so one late
      `session.stopped` expired every chain in the bundle (SUP-1441). The receiving side's
      acceptance and never the issuer's `passport.issue`, which sits at `iat` and would make a
      chain unexpirable at its own issuance. A chain **no node accepted** — one a peer refused, one
      a retry superseded before it was ever presented — records no acceptance by construction, and
      is judged where the bundle records its life **ending**: the refusal `passport.verify` for its
      exchange, or the `passport.issue` of the passport that replaced it, whichever is earlier, and
      never a span naming a link of the chain itself (SUP-1448). Where the bundle names neither an
      acceptance nor an end the chain is held to the end of the window, which is the stricter
      instant, and the step counts both groups;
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

- A session store that outlives its Pod makes the published key list a **history** (SUP-1430). The
  keys stay per process, which is what decision 3 rests on; what changed is that the public halves
  of the lifetimes before this one are published beside the ones in force, and that `verify`
  resolves a signer by `kid` across them. Nothing is loosened by it: every key in a list is
  published by one document, on one hostname, bound to one evidence digest, and every `kid` in it
  is held to being the RFC 7638 thumbprint of the key beside it.
- `verify` carries its own copy of the Cedar engine, the PSI result-hash rule and the schemas; it
  is a consumer of `packages/boundary`, `egress`, `passport`, `receipts`, `schemas`.
- `pin-root` must cache the collateral into the pack, or the last scene has a network wait.
- The recorded session bundle is publishable: it contains hashes, ranges and public documents only.
- A fixture bundle lives in the repository and `verify` runs over it in CI (ADR-007).
- Implemented in SUP-1250, with four points the implementation had to settle (architecture 7.1
  carries the detail):
  - **A missing required part is a defect of the bundle, not an unknown.** `verify` separates four
    statuses — `ok`, `failed`, `missing`, `not proven` — and `not proven` is only for what no bundle
    could carry: the root quotes' TCB status, revocation lists, the measurement registry and MAA
    (SUP-1268), and the Router's printed waiver (ADR-001 item 6). Everything else a bundle has to
    bring: a non-empty participant list, a signed trust section and an `identity.json` and a
    signatures file for every participant, an evidence bundle and a TLS leaf for every node that
    took part in an **admitted** session — which is why a peer refused at the digest step, Lab C in
    the storyboard, is legitimately without one — a policy set, an archived request and an archived
    entity set for every `handshake.policy.evaluate` span, and the document behind every receipt
    that names one. Three verdicts follow, each with its own exit code: **FAILED** (1) when
    something was checked and came out wrong, **INCOMPLETE** (3) when nothing is wrong and what is
    there is not enough, **VERIFIED** (0) otherwise. A stripped bundle and a tampered one are
    different accusations and read differently; both are nonzero, because the first word and the
    exit code are what a camera and a `verify … && echo ok` actually read. (Exit 2 stays what it
    was: a command that could not run at all.)
  - **The anchor is outside the bundle.** A trust section carries the officer **public** key it is
    signed with, so a pack, an officer key, a pinned root and a set of evidence bundles all produced
    by one party verify against each other and prove nothing. `verify` therefore takes
    `--trust <dir>` — a directory of published `<organization>/pack.json`, defaulting to the
    repository's own `policies/`, which is what a sceptic cloned and what the `verify` image
    carries — and refuses to run without one. For every organization in the bundle the officer key
    id and JWK must be the published ones, and every root its trust section pins must be published
    for the same cloud. A forger can copy a public officer key; it cannot sign a trust section with
    one. Where the anchor publishes no root for a cloud the bundle used, that is `missing`: the
    recording commits the deployed packs, whose roots are pinned and frozen (SUP-1258).
  - **The bundle leaves the Pod through the gate** at
    `/.well-known/cohort-agent/receipts/<session-id>/`, unauthenticated, and `verify --from` points
    at hostnames (CTO decision on SUP-1269; architecture 7.1a).
  - **A root in `trust/` is used only if an officer-signed trust section in the same bundle pins its
    fingerprint** *and* the anchor publishes it. Otherwise "verified against the root that came with
    the bundle" would be a sentence this tool could say.
  - **The session window comes from the signed spans**, not from the manifest, which nothing signs
    and which this tool writes itself when it assembles a bundle. A reader who could widen it could
    make any `issuedAt` fresh and any passport unexpired. The manifest's declared window is a
    cross-check: it has to contain the spans. A passport chain's own clock is read from the same
    signed timestamps and for the same reason, but per chain rather than over the whole window
    (step 6).
  - **Each probe of the counter-proposal search carries its own archived request.** ADR-003 item 4
    makes every probe a real evaluation with its own receipt and its own exchange hash, so a bundle
    without them has spans `verify` cannot replay.
