# Cohort Agent — architecture design

Status: draft for review (SUP-1238, stage 1 of SUP-1237). Author: CTO. Reviewers: Developer, DevOps.
Date: 2026-12-27. Platform facts below were checked against `Super-Protocol/swarm-cloud` at
`develop` commit `6a10571e` and against live clouds on 2026-12-27; each one names where it came from.

This document fixes the architecture of the Cohort Agent application: what it reuses from the
platform, what it builds, and what the three outcomes of the storyboard actually prove. Each
decision has an ADR in `docs/adr/` with the alternatives that were considered. Where a decision
depends on a stage-1 spike that has not reported yet (SUP-1239 PSI, SUP-1240 Cedar, SUP-1241
stand readiness), the document states the default and what would change it.

Vocabulary used throughout:

- **Platform** — Super Swarm: confidential clouds on TEEs, the PKI Authority, Deployment
  Evidence at `/.well-known/swarm-evidence`, the marketplace and its gatekeeper. Not changed by
  this work.
- **Node** — one deployment of Cohort Agent in one organization's cloud. Five in the video:
  Pharma, Clinic, Lab A, Lab B, Lab C.
- **Peer** — another node this node talks to.
- **Perimeter** — the node's own cluster space. Data, raw notes, the MCP server and the model
  calls live inside it. Only typed A2A messages leave it.
- **Receipt** — a signed OpenTelemetry span. A session's receipts form a **bundle** that the
  `verify` CLI checks.

## 1. System overview

```mermaid
flowchart LR
  subgraph Pharma["Pharma node (cloud 1)"]
    PG[gate] --> PN[node]
    PN --> PR[(receipts)]
  end
  subgraph Clinic["Clinic node (cloud 2)"]
    CG[gate] --> CN[node]
    CN --> CM[records MCP]
    CN --> CR[(receipts)]
    CN -. OpenAI API over pinned channel .-> Router[Confidential Router]
  end
  subgraph Labs["Lab A / Lab B / Lab C (cloud 2 or 3)"]
    LG[gate] --> LN[node]
  end
  PN -- "A2A over HTTPS, pinned" --> CG
  CN -- "A2A over HTTPS, pinned" --> LG
  CN <-- "PSI rounds (typed A2A)" --> LN
```

Every node runs the same images from the same listing version. The only thing that differs
between organizations is one Kubernetes Secret, the **organization pack**, holding the role, the
Cedar policy set with its human signature, the pinned peer-cloud roots, the approved peer
digests, the Confidential Router key and the synthetic dataset pointer. Secrets enter
Deployment Evidence as metadata only, so the five deployments attest to **one digest** and the
digest is a property of the listing version, exactly as the marketplace gatekeeper expects
(`apps/swarm-marketplace-api/src/app/gatekeeper/gate-reconciler.service.ts:279-286`). Lab C's
patched build is another listing version and therefore another digest.

The consequence for the storyboard: the two digests pinned in the header (Pharma, Clinic) are the
same value. That is a feature — "both run the approved code" — and the Design Engineer should
plan the header around it (open question Q6).

### 1.1 Containers in a node

| Container | Image | Role |
|---|---|---|
| `gate` | `ghcr.io/super-protocol/cohort-agent/gate` | Inbound gate. Target of the Ingress. Admits a caller only after verifying the caller's evidence host, digest and key binding (ADR-001). Serves `/.well-known/cohort-agent/identity.json` and the A2A Agent Card. Forwards admitted requests to `node` on localhost. |
| `node` | `ghcr.io/super-protocol/cohort-agent/node` | A2A server and client, handshake orchestration, Cedar boundary engine, egress gateway, passport issuer and verifier, PSI party, local agent, receipt signer. Listens on localhost only. |
| `records-mcp` | `ghcr.io/super-protocol/cohort-agent/records-mcp` | MCP server over the organization's synthetic notes. Present in every deployment, inert where the pack has no dataset. Reachable from `node` only. |
| `dashboard` | `ghcr.io/super-protocol/cohort-agent/dashboard` | Demo UI (stage 3). Read-only view of the node's session state and receipts. |

`gate` and `node` are two containers of one Pod. The gate is deliberately a separate container
with a small code surface: it is the application's counterpart of the marketplace gatekeeper,
and its one job is to make sure nothing reaches `node` from a peer that has not been verified.

### 1.2 Trust chain, end to end

```mermaid
graph LR
  HW["TEE hardware"] -->|quote in root CA extension| Root["Cloud PKI root"]
  Root -->|signs| Signer["Evidence signer"]
  Signer -->|JWS| Bundle["/.well-known/swarm-evidence"]
  Bundle -->|certFingerprint| TLS["Node hostname TLS leaf"]
  TLS -->|served over this channel| Identity["identity.json: node keys"]
  Identity -->|signs| Receipts["Receipts (OTel spans)"]
  Identity -->|signs| Passport["Passports (task tokens)"]
  Policy["Organization pack: pinned roots, approved digests, Cedar policy, officer signature"] -->|decides| Admit["ADMITTED / DECLINED / BLOCKED"]
```

Reading this chain from the bottom: a receipt is trusted because the receipt key is listed in
an identity document; the identity document is trusted because it was served on a hostname whose
TLS leaf is bound by JWS to Deployment Evidence; the evidence is trusted because its signer
chains to a root the organization **pinned by signed policy**; the root is trusted because a
human verified its embedded TEE quote before pinning it. No link is "the marketplace said so" and
no link is trust-on-first-use.

## 2. Decision 1 — Trust model and peer attestation, both directions (ADR-001)

### 2.1 What the platform gives us

- `verifyHostname` in `@swarm-cloud/swarm-attestation` (`libs/swarm-attestation/src/verify.ts:22-84`): fetches the bundle, validates the chain, requires the chain root to be in the caller's trusted list, verifies the JWS, checks freshness with `maxBundleAge`, binds `certFingerprint` to `observedTlsFingerprint`, and with `requireHardwareBoundSigner: true` refuses a signer whose certificate was not issued against a hardware quote (`types.ts:176-201`).
- The verifier accepts a `fetcher` (`verify.ts:86-121`). This is the hook that lets the application fetch the bundle over the very connection it will keep using.
- The marketplace gatekeeper is the reference consumer: `apps/marketplace-gatekeeper/src/app/evidence.service.ts:66-120` runs the check against a declared digest; `captureTlsFingerprint` (`:143-160`) observes the live leaf; `listeners.service.ts:185-194` and `:236-279` admit a caller on mTLS identity and then on the evidence verdict.

### 2.2 What is reused, what is new

| Reused as-is | Reused as a pattern (re-implemented) | New |
|---|---|---|
| `verifyHostname`, `sha256Fingerprint`, `fingerprintsEqual`, `MemoryCache` | Verdict cache keyed by `host::expectedDigest` (`evidence.service.ts:44-59`) | Pinned channel: one `https.Agent` per peer whose `checkServerIdentity` enforces the fingerprint captured on the first connection, used for the evidence fetch **and** every A2A request after it |
| `hexDigest` normalisation (`evidence.service.ts:130-140`) | Admit-then-forward split between a gate and a service (`listeners.service.ts`) | Policy-sourced trust: roots and approved digests come from the organization's signed pack, never from the peer, never recorded on first sight |
| Bundle types (`DeploymentEvidencePayload`, `VerifyOk`, `SignerBinding`) | | Identity document on the evidence host, and the key-binding check built on it |
| | | Symmetric handshake with the three outcomes and receipts for every step |

Explicitly **not** reused: the marketplace's root pinning in `gate-reconciler.service.ts:291-297`,
which records "the first chain observed from a cloud the organization connected" as the anchor.
That is trust-on-first-use. For peer clouds it is ruled out: a root enters a node's trust store
only inside the organization pack, signed by the privacy officer, after `cohort-agent policy
pin-root` has verified the root certificate's embedded TEE quote (section 2.6).

### 2.3 Outbound: before this node sends anything

```mermaid
sequenceDiagram
  participant N as node (caller)
  participant P as peer gate
  N->>P: TLS connect (public CA), capture leaf fingerprint F
  Note over N: agent pinned to F for the life of the session
  N->>P: GET /.well-known/swarm-evidence (over pinned agent)
  N->>N: verifyHostname(observedTlsFingerprint=F, trustedRoots=pack.roots[peerCloud], maxBundleAge=5m, requireHardwareBoundSigner=true)
  N->>N: hexDigest(payload.evidenceDigest) ∈ pack.approvedDigests[peer]
  N->>P: GET /.well-known/cohort-agent/identity.json (over pinned agent)
  N->>N: identity.signature verifies with identity.keys.receipt; identity.hostname == peer; identity.evidenceDigest == observed digest
  Note over N: span handshake.peer.verified {F, digest, root, signerBinding, identityHash}
```

Every step is a receipt span (section 7). Failure at any step is **BLOCKED** and the session
never sends an A2A message. Because the fetch and all later traffic share the pinned agent,
there is no window in which the server behind the hostname can change between check and use: a
rotated certificate fails the pin, the agent is discarded, and the handshake starts over from
the TLS step. This closes the gap the marketplace gatekeeper has, where `captureTlsFingerprint`
opens one socket and `verifyHostname` fetches on another.

Parameters, all from the organization pack with these defaults: `maxBundleAge` 5 minutes
(producers republish every few minutes; the marketplace default is 15), verdict cache 30 seconds,
`requireHardwareBoundSigner: true` always.

### 2.4 Inbound: before this node serves anything

The gate terminates nothing — TLS ends at the cloud gateway, and the gate sees plain HTTP from
it. So inbound channel binding is not available from TLS, and the gate establishes the caller's
identity differently: it runs the **same outbound check against the caller's own evidence host**
and asks the caller to prove possession of a key listed in the caller's identity document.

```mermaid
sequenceDiagram
  participant C as caller node
  participant G as gate (callee)
  participant N as node (callee)
  C->>G: POST /a2a/handshake/hello {callerHost, callerKeyId, callerPolicyHash, callerPolicySigner, exchangeRequest}
  G-->>C: {nonce, calleeHost}
  par caller verification
    G->>G: outbound check of callerHost (2.3): roots, hardware-bound signer, freshness, digest ∈ approved, identity.json lists callerKeyId
  end
  C->>G: POST /a2a/handshake/prove {nonce, jws over JCS({nonce, calleeHost, callerHost, exchangeRequestHash}) by callerKey}
  G->>G: verify jws with the key from identity.json; nonce single-use, 60 s
  alt attestation failed
    G-->>C: BLOCKED {stage, reason}
  else attested
    G->>N: exchangeRequest (AuthZEN) + caller identity
    N->>N: Cedar evaluate against own policy set
    N-->>G: decision + diagnostics (+ counter-proposal, once)
    G-->>C: ADMITTED {passport} | DECLINED {cedar diagnostics}
  end
```

The caller's **client identity key** is generated inside the attested workload at start-up
(WebCrypto ES256, non-extractable) and bound to the caller's evidence by publication: the
caller's own gate serves `identity.json` on the hostname whose TLS leaf is in the caller's
Deployment Evidence. The gate of the callee fetched that document over a channel pinned to that
leaf. Whoever can serve on that hostname is, by the platform's own claim, the deployment the
evidence describes.

Of the two binding options the issue names, this is the realisable one today. The alternative,
`verifyWorkloadEvidence` request binding, would have the caller obtain a `NodeRequestEnvelope`
over its key from the node-local attestation API (`libs/evidence-signing/src/local-api.ts:23`,
documented in `apps/swarm-cloud-docs/docs/architecture/workload-attestation-local-api.md`). That
API is a contract, not an implementation: nothing in `apps/swarm-node/src` serves
`/v1/attestation/request` at `develop` today, and statements are produced only at lock time. It
is recorded as the upgrade path (section 2.7), not as the design.

Putting the fingerprint "in the evidence bundle" is not possible for an application: the bundle
is produced by the platform from the Kubernetes snapshot taken at lock, and a key generated at
runtime inside a published (frozen) space has no way into it.

### 2.5 The three outcomes

| Outcome | Where it is decided | What reached the callee |
|---|---|---|
| **BLOCKED** | Attestation stage, on either side (2.3 or 2.4) | Handshake metadata only: hostnames, key id, policy hash, the exchange request *hash*. No A2A task message, no exchange request body is evaluated. "0 bytes" in the video means zero bytes of payload; the receipts say exactly what was exchanged. |
| **DECLINED** | Boundary stage: both sides attested, Cedar on at least one side returns no matching permit for the proposal and for the one counter-proposal | The exchange request. No data. |
| **ADMITTED** | Both sides attested, both engines permit | A passport scoped to the admitted request; the session proceeds over the pinned channel |

### 2.6 Root pinning is a signed policy decision

`cohort-agent policy pin-root <cloud-hostname>` fetches `/.well-known/swarm-evidence` of the peer
cloud's control plane, takes the chain root, and verifies the TEE quote embedded in the root
certificate's `0.6.9.42.840.113741.1337.6` extension together with the `1.3.6.1.3.8888.4`
network-type extension — the same checks the Chrome extension runs in
`apps/swarm-chrome-extension/src/utils/root-tee-evidence.ts:354` with
`@super-protocol/attestation-wasm`. The verified root PEM, its fingerprint, the quote verdict
and the operator's identity go into the organization pack, which the privacy officer signs. A
node refuses to start with an unsigned pack. There is no code path that adds a root at runtime.

### 2.7 Known platform gaps and whether the video needs a follow-up

| Gap | Fact | Needed for the video? | Follow-up |
|---|---|---|---|
| `swarm-attestation` does not verify `rootCaTeeQuote` client-side | README of the library; the bundle field carries the sentinel `{"status":"not-implemented"}` on every live host checked; the real quote is in the root certificate extension (`trust-and-attestation.md`, "The root of trust") | **Yes**, for the line "chain verified to the TEE root". Closed on the application side: `pin-root` verifies the root's embedded quote with `@super-protocol/attestation-wasm`, and `verify` re-runs that check on the roots in the bundle. | Platform: a `quoteVerifier` injection point in `verifyHostname` so every consumer gets it. CTO files it; not blocking. |
| Hardware-bound signer floor | On 2026-12-27 `verifyHostname` reports `signerBinding.hardwareBound: false` (chain length 2, signed by "Super Swarm Evidence Subroot CA Level 1" directly) for `azure-test.swarm.superprotocol.dev`, `analyst-stand.conf-apps.superprotocol.dev`, `azure-prod.swarm.superprotocol.dev` and `api.router.superprotocol.com`; `true` (`sev-snp`, `quote`, chain length 3) for `qwen-92c2c889.swarm.superprotocol.dev`. The floor is sp-vm `build-488-release` and API `develop` at `6d36444` (`keys-and-certificates.md`, "Minimum node image"). | **Yes.** With `requireHardwareBoundSigner: true` every handshake on today's azure-test is BLOCKED. Either both recording clouds are rolled to the floor, or the demo is dishonest. | SUP-1241 (DevOps): confirm or schedule the roll on azure-test and on the second cloud. Blocking for stage 4, not for stage 2. |
| Node-local attestation API not implemented | No handler for `/v1/attestation/request` in `apps/swarm-node/src` | No. Identity-by-publication (2.4) is sufficient for the storyboard's claims. | Platform roadmap (SUP-637). When it lands, `identity.json` gains a `NodeRequestEnvelope` over the client key and `verify` gains a quote-level binding. |
| `@swarm-cloud/swarm-attestation` is `private: true`, not published | `libs/swarm-attestation/package.json` | Yes, to build at all. | Publish from swarm-cloud CI (DevOps). Interim: vendored copy with recorded commit (ADR-002). |
| Cluster-scoped RBAC is not attested | `deployment-evidence.md`, "It is not proof that nobody anywhere can enter the pods" | No; stated in the threat model (section 9). | None. |

## 3. Decision 2 — Stack (ADR-002)

TypeScript on Node 22 LTS, NestJS for `gate`, `node` and `records-mcp`, Next.js 15 for the
dashboard, pnpm workspaces with Nx, Biome, vitest — the swarm-cloud conventions, so the
Developer, the CI recipes and the review checklist carry over, and so `@swarm-cloud/swarm-attestation`
is consumed in its native language.

| Concern | Library | Version pinned at design time | Why |
|---|---|---|---|
| Evidence verification | `@swarm-cloud/swarm-attestation` | swarm-cloud `develop` `6a10571e` (vendored until published) | The platform verifier; the only honest way to say "we verify Deployment Evidence" |
| Root TEE quote | `@super-protocol/attestation-wasm` 0.1.1, `@super-protocol/attestation-common` 0.1.1 | npm, BSL-1.0 | What the Chrome extension uses; license needs the CEO's eye (Q3) |
| Boundaries | `@cedar-policy/cedar-wasm` 4.16.0 | Apache-2.0 | Official Cedar engine compiled to WASM; SUP-1240 confirms expressiveness and determinism |
| PSI | `@openmined/psi.js` 2.0.6 (default), APSI if SUP-1239 says so | Apache-2.0 | Decided by measured numbers in SUP-1239 |
| Passport, JWS | `jose` 6.x, `@peculiar/x509` | MIT | Already peer dependencies of the verifier |
| Receipts | `@opentelemetry/api` 1.10, `@opentelemetry/sdk-node` 0.303 | Apache-2.0 | Standard SDK; standard OTLP JSON on disk |
| A2A | `@a2a-js/sdk` 1.3 | Apache-2.0 | The reference JS SDK of the A2A project |
| MCP | `@modelcontextprotocol/sdk` 1.32 | MIT | The reference SDK |
| Model | Confidential Router, OpenAI-compatible `/v1` | production: `qwen/qwen3-coder-next` | Already in production; attested like any other peer |

Deviations from "NestJS everywhere": `verify` is a plain Node CLI (no DI container, so it stays
auditable and starts in under a second, which the storyboard needs); the PSI binding is a thin
package around the chosen library with no framework dependency so it can be swapped after
SUP-1239 without touching the node.

## 4. Decision 3 — Boundary model (ADR-003)

### 4.1 Cedar schema

```cedarschema
namespace Cohort {
  entity Organization = { trustDomain: String };
  entity Agent in [Organization] = { role: String, deploymentDigest: String };
  entity AttributeClass = { sensitivity: String };
  entity Dataset in [Organization] = { attributeClasses: Set<String>, synthetic: Bool };

  type ExchangeContext = {
    outputKind: String,          // "aggregate" | "range" | "psi-cardinality"
    minSampleSize: Long,         // k the requester proposes to suppress below
    roundingWidth: Long,         // bucket width for ranges
    attributeClasses: Set<String>,
    rawRecords: Bool,            // always false from the egress gateway; here so a forbid can name it
    freeText: Bool,              // same
    purpose: String,             // closed enum, e.g. "cohort-feasibility"
    passportDepth: Long,         // 0 for Pharma -> Clinic, 1 for Clinic -> Lab
    passportKMax: Long           // utility ceiling carried in the passport scope
  };

  action Exchange appliesTo { principal: [Agent], resource: [Dataset], context: ExchangeContext };
  action RunPsi   appliesTo { principal: [Agent], resource: [Dataset], context: ExchangeContext };
  action Delegate appliesTo { principal: [Agent], resource: [Agent],   context: ExchangeContext };
}
```

The exchange request is the **context** of a Cedar request, not an entity: it is per handshake,
hashed, and never stored as an entity in either engine. The entities are slow-changing facts
each organization holds about itself and about its approved peers (their trust domains and
digests come from the pack).

### 4.2 Clinic's policy set, as the storyboard shows it

```cedar
@id("clinic-aggregates")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "aggregate" || context.outputKind == "range"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
forbid (principal, action, resource) when { context.rawRecords };

@id("clinic-no-free-text")
forbid (principal, action, resource) when { context.freeText };
```

Lab B's variant has `context.minSampleSize >= 50`. Lab B is DECLINED not because 50 is "stricter"
in the abstract but because the proposal space is empty: the passport Pharma issued carries
`kMax: 20` (a feasibility answer suppressed below 50 is useless to Pharma), so the counter-proposal
with `minSampleSize: 50` falls outside the passport scope on the Clinic side and Clinic's engine
returns no matching permit. Both engines' diagnostics go into the receipts; the one on screen is
Lab B's `no matching permit` for the initial proposal.

### 4.3 AuthZEN request shape at the handshake

```json
{
  "subject":  { "type": "agent",   "id": "spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a…/i-01" },
  "action":   { "name": "exchange" },
  "resource": { "type": "dataset", "id": "clinic-records" },
  "context":  {
    "outputKind": "range", "minSampleSize": 10, "roundingWidth": 20,
    "attributeClasses": ["dx.c50", "biomarker.x.presence", "age.band"],
    "rawRecords": false, "freeText": false, "purpose": "cohort-feasibility",
    "passportDepth": 1, "passportKMax": 20
  }
}
```

The response is AuthZEN's `{ "decision": boolean, "context": { "reason_admin": { "cedar": …diagnostics… } } }`.
The mapping to Cedar is mechanical and deterministic: `subject` → principal entity, `action.name`
→ `Cohort::Action::"<Name>"`, `resource` → resource entity, `context` → context record. The request
is canonicalised with JCS (RFC 8785) and its SHA-256 is the `exchangeHash` that appears in the
handshake proof, the passport and the receipts.

### 4.4 Both sides evaluate the same request

Each side evaluates the identical canonical request against **its own** policy set and entities.
The requester evaluates before sending ("would I accept my own proposal under my policy?") and
the responder evaluates on receipt. A responder may return at most one counter-proposal (only
`minSampleSize` and `roundingWidth` may move, only upward); the requester evaluates it once. No
further rounds, no human in the loop, no default-allow anywhere: an engine error, a missing
entity or a schema validation failure is a Deny.

### 4.5 Policy versioning, human signature, hashing

A policy set is a directory:

```
policies/<org>/
  schema.cedarschema
  *.cedar
  entities.json           # organization, datasets, attribute classes
  policy-set.json         # version, author, approvedBy, approvedAt, files with sha256
  policy-set.sig          # JWS (ES256) by the privacy officer over JCS(policy-set.json)
```

`policySetHash = sha256(JCS(policy-set.json))`, where `policy-set.json` lists every file with its
own hash, so the hash is stable across machines and line endings (SUP-1240 confirms this on the
Cedar side). The officer's public key is in the organization pack; the node refuses an unsigned or
mis-signed set at start-up and records `policy.loaded {hash, signer, version}` as its first
receipt. The hash and the signer's key id travel in every handshake hello and in every passport,
so a peer and later `verify` can tell exactly which policy decided.

The policy set is **not** in Deployment Evidence (it lives in the Secret). The attested code
states what it loaded, in a signed receipt. That is the right layering: the platform attests the
code, the code attests its configuration.

## 5. Decision 4 — A2A messages and the egress gateway (ADR-004)

### 5.1 Messages that cross the boundary

All cross-boundary traffic is A2A (`@a2a-js/sdk`) with **DataPart only**. The Agent Card is served
by the gate at the SDK's well-known path and lists exactly these schemas (JSON Schema 2020-12,
`additionalProperties: false`, in `packages/schemas/a2a/`):

| Schema | Direction | Content |
|---|---|---|
| `HandshakeHello`, `HandshakeProve`, `HandshakeDecision` | both | Section 2.4 |
| `CohortCriteria` | Pharma → Clinic | `criteria: [{ id: enum, op: enum, value: enum|range }]`, `attributeClasses`, `purpose` |
| `LabRequest` | Clinic → Lab | `attributeClass` (one), `cohortHandle` (opaque id), PSI parameters, passport chain |
| `PsiRound` | Clinic ↔ Lab | Protocol name, round number, opaque protocol bytes (base64), sizes **not** included |
| `CohortResult` | Lab → Clinic → Pharma | `cohortSize: { kind: "range", low, high, width } | { kind: "suppressed", k }`, `dropoutFactor: { criterionId: enum, share: range }`, `provenance: { psiResultHash?, policyHash, receiptSpanIds }` |

### 5.2 Egress gateway rules

The gateway is a deterministic function in `packages/egress`, no I/O, fully unit-tested, and it is
the only path from `node` to the network. Rules, in order:

1. The message validates against one of the schemas above; anything else is dropped.
2. Every string field is either an enum member from the policy's vocabulary or matches
   `^[a-z0-9][a-z0-9._:-]{0,63}$`. There is no free-text field in any schema, so the "no free
   text" rule is structural, and the forbid policy in Cedar is defence in depth.
3. No message carries a record: no patient identifier, no note, no row. The schemas have no place
   for one.
4. Counts are suppressed below `k` (the admitted `minSampleSize`) and otherwise rounded into a
   bucket of the admitted `roundingWidth`: `n = 47, k = 10, width = 20` → `40–60`.
5. Shares in `dropoutFactor` are ranges, never exact.
6. Each message that leaves gets a receipt `egress.message {schema, hash, k, width}` and the
   message itself is stored in the session bundle.

The one-line Lab C patch lives here, in `packages/egress/src/rules/k-threshold.ts`, and that is
what makes Lab C's digest differ.

### 5.3 MCP stays inside

`records-mcp` exposes `search_notes`, `read_note`, `list_cohort_candidates` over MCP to `node` on
the Pod network only. Raw notes flow `records-mcp → node → Confidential Router` and back; nothing
from that path is addressable by the egress gateway except through `CohortResult`. The
Confidential Router endpoint is treated as a peer: its evidence host and approved digest are in
the organization pack and the same pinned-channel check runs before the first completion.

## 6. Decision 5 — Agent passport (ADR-005)

- **SPIFFE ID**: `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>/<instance>`, where the trust
  domain is the node's public hostname, `digest12` the first 12 hex of the deployment's evidence
  digest, `instance` a per-start random id. SVID formats follow the SPIFFE X509-SVID and JWT-SVID
  specifications; the issuer is the node itself, with the workload identity key published in
  `identity.json`. There is no SPIRE: a SPIRE agent cannot attest a tenant Pod on this platform and
  a SPIRE server inside the Pod would be theatre. Wording: "SPIFFE identity", never "SPIRE".
- **Task-bound token** (JWT, ES256, holder-of-key): `iss`, `sub` (SPIFFE IDs), `aud` (peer SPIFFE
  ID), `exp` ≤ 15 min, `jti`, `cnf.jkt` (thumbprint of the holder's identity key), `task { id,
  purpose, parentJti, depth }`, `scope { attributeClasses, outputKinds, kMin, kMax, roundingWidthMin,
  notAfter }`, `policy { hash, signer }`, `exchange { hash }`. Delegation uses the RFC 8693 shape
  (`act` claim names the delegating node).
- **Scope narrowing** on delegation, checked by the issuer and re-checked by every receiver: sets
  may only lose members, `kMin` may only rise, `kMax` may only fall, `roundingWidthMin` may only
  rise, `exp` may only come earlier, `depth = parent.depth + 1 ≤ 2`. A violation is an issuer bug
  and a receiver Deny.
- **Verification on receipt**: the full chain travels with the message. Each link's signature is
  checked with the issuer key from that issuer's identity document (fetched during that peer's
  attestation, so a lab verifies Pharma's root token with Pharma's published key even though Lab
  never talked to Pharma); `cnf.jkt` of the last link must be the key that signed the handshake
  proof; adjacent links must narrow.
- Wording in all material: **compatible with the IETF WIMSE draft**, never "implements WIMSE".

## 7. Decision 6 — Receipts (ADR-006)

Spans come from the standard `@opentelemetry/sdk-node` tracer with a custom `SpanProcessor` that,
on span end, serialises the span to its OTLP JSON form, canonicalises it with JCS and signs it
(ES256) with the **receipt key** generated inside the workload at start and listed in
`identity.json`. Exporter: OTLP JSON to a file spool in the session directory; an OTLP/HTTP
exporter can be enabled in parallel so a customer's APM sees the same spans.

Span names and the attributes `verify` relies on (all under `cohort.*`):

| Span | Attributes |
|---|---|
| `policy.loaded` | `policy.hash`, `policy.version`, `policy.signer_kid` |
| `handshake.peer.tls` | `peer.hostname`, `peer.tls_fingerprint` |
| `handshake.peer.evidence` | `peer.evidence_digest`, `peer.root_fingerprint`, `peer.signer_binding`, `peer.bundle_issued_at`, `peer.evidence_bundle_hash` |
| `handshake.peer.digest` | `peer.expected_digests`, `peer.observed_digest`, `decision` |
| `handshake.peer.identity` | `peer.identity_hash`, `peer.identity_key_kid`, `peer.receipt_key_kid` |
| `handshake.policy.evaluate` | `exchange.hash`, `policy.hash`, `cedar.decision`, `cedar.diagnostics` (policy ids), `cedar.engine_version`, `side` (`requester`/`responder`), `round` |
| `handshake.outcome` | `outcome` (ADMITTED/DECLINED/BLOCKED), `stage`, `reason` |
| `passport.issue` / `passport.verify` | `token.jti`, `token.parent_jti`, `token.scope_hash`, `token.depth`, `narrowing.ok` |
| `psi.run` | `psi.protocol`, `psi.library_version`, `psi.input_size_self_bucket`, `psi.result_hash` |
| `egress.message` | `message.schema`, `message.hash`, `egress.k`, `egress.width`, `egress.suppressed` |
| `agent.model.call` | `model.endpoint_host`, `model.evidence_digest`, `model.name`, `prompt.hash`, `completion.hash` (no text) |

Every span also carries `cohort.session_id`, `cohort.node.spiffe_id`, `cohort.node.evidence_digest`.

Binding each span to the issuing node's Deployment Evidence is the chain in 1.2: span → receipt
key → `identity.json` → served on the evidence host → bound by the peer's observation span
`handshake.peer.identity`, which that peer signed with its own receipt key. In a two-party
session each party vouches for the other's key binding; `verify` makes the cycle explicit.

### 7.1 Bundle layout

```
receipts/<session-id>/
  manifest.json                 # session id, participants, started/ended, sha256 of every file below
  spans/<node>.otlp.json        # standard OTLP ExportTraceServiceRequest JSON
  signatures/<node>.jsonl       # {spanId, jws} per span; payload = JCS(span)
  identity/<node>.json          # identity.json as fetched by the peer
  evidence/<node>.bundle.json   # /.well-known/swarm-evidence as fetched at session time
  evidence/<node>.tls-leaf.pem  # the TLS leaf observed on the pinned channel
  trust/<cloud>.root.pem        # pinned roots, from the packs
  policies/<org>/…              # policy set + policy-set.sig
  messages/<hash>.json          # every A2A message that crossed a boundary
  tokens/<jti>.jwt              # every passport
```

`verify <dir>` (section 8 of ADR-006 has the exact steps) re-checks every evidence bundle against
the pinned roots offline, re-verifies the roots' embedded quotes, re-verifies every span
signature, replays Cedar for every `handshake.policy.evaluate` span, walks the passport chain,
re-hashes messages against `egress.message` spans and prints the storyboard's lines. Anything it
cannot prove it prints as "not proven", never as silence.

## 8. Decision 7 — Repository, CI, images, SBOM, listing (ADR-007)

```
apps/
  node/            NestJS: handshake, boundary, egress, passport, receipts, local agent, PSI party
  gate/            NestJS: inbound gate, identity.json, Agent Card, forwarder
  records-mcp/     MCP server over synthetic notes
  dashboard/       Next.js demo UI (stage 3)
  verify/          plain Node CLI
packages/
  peer-attestation/  pinned channel + verifyHostname wrapper + pack-sourced trust + pin-root
  boundary/          Cedar schema, AuthZEN mapping, intersection, policy-set hashing
  egress/            schemas enforcement, rounding, k-threshold
  passport/          SPIFFE IDs, SVIDs, task tokens, narrowing
  receipts/          span processor, signer, bundle writer/reader
  psi/               binding to the chosen library
  schemas/           JSON Schemas (A2A, identity.json, policy-set, bundle manifest)
  vendor/swarm-attestation/   vendored copy until published; VENDOR_SOURCE.json records the commit
policies/            pharma/, clinic/, lab-a/, lab-b/ example packs (unsigned templates + signed demo copies)
data/synthetic/      notes and candidate tables, every file headed "SYNTHETIC DATA"
listing/
  app.yaml           the marketplace listing (mirrored to swarm-marketplace-catalog by PR)
  chart/             Helm chart `cohort-agent`
  versions/labc/     the Lab C listing version — stand only, never the public catalog
docs/architecture.md, docs/adr/
.github/workflows/
  ci.yml             lint, typecheck, unit tests, schema tests, policy tests, verify over a fixture bundle
  image.yml          buildx per app → ghcr.io/super-protocol/cohort-agent/<app>; SBOM (syft, SPDX) as OCI referrer and release asset; digests in the job summary
  listing-check.yml  the catalog's apps/tests against listing/
  vendor-check.yml   vendored verifier equals upstream at VENDOR_SOURCE commit
```

Images: one multi-stage Dockerfile per app, base images pinned by digest, `pnpm fetch` from the
lockfile, no network at build time beyond the registry. Tags `v<semver>` build and publish;
`main` builds and publishes `:main-<sha>` for the stand. The SBOM lists Cedar, the PSI library,
the OTel SDK and `jose` with exact versions: that is the answer to "is this really Cedar?".

Listing (`swarm.cloud/v1alpha1 AppDefinition`): one component `cohort-agent` from the chart,
images declared by digest, parameters `hostname` (widget `hostname`), `organizationPack`
(sensitive, textarea: the signed pack JSON), `routerApiKey` (sensitive). The hostname-derived
fields are excluded from evidence exactly as `apps/confidential-router/app.yaml` does
(`/spec/rules/0/host` on the Ingress and the public ConfigMap `data`); nothing else varies between
deployments outside Secrets. `evidence.expectedDigest` is read from two real deployments, never
from the render (marketplace skill, trap 7).

The Lab C version: branch `demo/lab-c-patch` off the release tag with one line changed in
`packages/egress/src/rules/k-threshold.ts`, tag `v0.1.0-labc.1`, images and SBOM built by the same
workflow, `listing/versions/labc/app.yaml` naming those digests with the title suffix "[demo:
egress threshold disabled]". It is seeded to the recording stand's private marketplace as a
one-app slice and is **not** merged to the public catalog.

## 9. Decision 8 — Threat model of the storyboard (ADR-008)

| Scene | Proves | Does not prove |
|---|---|---|
| Header digests | Both nodes attest to the approved listing version's digest, bound to their TLS leaves, chaining to roots pinned by signed policy | That the listing's images were built from this repository (reproducible builds are a goal, SBOM is evidence, not proof) |
| **ADMITTED** (Lab A) | Lab A's hostname serves fresh evidence, hardware-bound signer, root pinned by Clinic's officer, digest approved, identity key bound by publication; Lab A proved possession of that key; Cedar on both sides permitted the canonical request; passport narrowed | That Lab A's dataset is real (it is synthetic and says so); that nobody with cluster-scoped RBAC in Lab A's cloud could enter the Pod (platform caveat); that the root's TEE quote is current (verified at pin time and by `verify` against the collateral available then) |
| **DECLINED** (Lab B) | Everything ADMITTED proves about attestation, plus: the real Cedar engine on Lab B's side returned no matching permit for the proposal, the one counter-proposal fell outside the passport scope; the policy ids in the diagnostics are from the signed set | That Lab B's policy is "stricter" in general — only that it had no intersection with this request |
| **BLOCKED** (Lab C) | Lab C's hostname serves valid, fresh, hardware-bound evidence whose digest is **not** an approved one; the exchange request body was never evaluated and no A2A task message was sent; the diff between listing versions is one line | That the patched code is malicious; that Lab C could not talk to anyone else (nothing here restricts Lab C's own egress); that "0 bytes" includes the handshake metadata, which did cross |
| **verify** | Offline: every bundle, span signature, Cedar decision, passport narrowing, message hash and PSI result hash re-checked against pinned roots and the roots' quotes | Collusion of all parties in a session (each party's key binding is attested by the other's observation); anything about data that never left a perimeter |

Residual risks and their owners are in ADR-008.

## 10. Stage plan hooks

| Stage | This document's inputs |
|---|---|
| 2 — core | ADR-001, 002, 003, 004, 006; `packages/peer-attestation`, `boundary`, `egress`, `receipts`; `apps/gate`, `apps/node` with the handshake and the three outcomes; the hardware-bound signer requirement is a **stand** requirement, not a code switch |
| 3 — PSI, passport, local agent, dashboard | ADR-005, SUP-1239, `records-mcp`, Confidential Router as a peer |
| 4 — verify, listing, deployments, recording | ADR-007, SUP-1241, two deployments to read the digest, Lab C version on the stand |

## 11. Open questions

| # | Question | Owner | Needed by |
|---|---|---|---|
| Q1 | Roll azure-test and the second recording cloud to the hardware-bound signer floor (sp-vm ≥ build-488, API ≥ `6d36444`); confirm `signerBinding.hardwareBound: true` on a tenant hostname in each | DevOps (SUP-1241) | stage 4 start |
| Q2 | Publish `@swarm-cloud/swarm-attestation` to npm from swarm-cloud CI; until then the vendored copy is pinned to `6a10571e` | DevOps + Developer; CTO files the swarm-cloud issue | end of stage 2 |
| Q3 | `@super-protocol/attestation-wasm` is BSL-1.0; confirm compatibility with the application's license, or scope it to the `pin-root` and `verify` tools | CEO (license), CTO | before the repository goes public |
| Q4 | Node port of the Chrome extension's `verifyRootCertificate` (its WASM loader uses `chrome.runtime.getURL`) | Developer, stage 2 | stage 2 |
| Q5 | Stand marketplace accepts a listing version seeded from outside the catalog repository (the Lab C slice); prerelease semver accepted or `0.1.1` with a demo title | QA/DevOps (SUP-1241 item 4) | stage 4 |
| Q6 | Header shows two identical digests by design; storyboard and visual language to reflect it | Design Engineer, Videographer (via CEO) | stage 3 |
| Q7 | Voice-over wording "SPIFFE identity" with no SPIRE, and "compatible with the IETF WIMSE draft" | CEO | stage 5 |
| Q8 | PSI library, measured | Developer (SUP-1239) | stage 3 |
| Q9 | Cedar WASM determinism and policy-set hash stability | Developer (SUP-1240) | stage 2 |
| Q10 | Confidential Router endpoint, model and per-deployment key provisioning through the listing Secret | DevOps (SUP-1241 item 3) | stage 3 |
| Q11 | Trust domain = node hostname (decided here); confirm no collision with the marketplace's DNS zone plan for five hostnames | CTO, DevOps | stage 4 |
| Q12 | Platform `quoteVerifier` injection in `verifyHostname` and the node-local attestation API — roadmap items, not blocking | CTO | — |

Nothing in this list is implicit: a question without an owner does not exist here.
