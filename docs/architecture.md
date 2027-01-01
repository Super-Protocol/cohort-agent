# Cohort Agent — architecture design

Status: revised after Developer and DevOps review (SUP-1238, stage 1 of SUP-1237). Author: CTO.
Date: 2026-12-27. Platform facts below were checked against `Super-Protocol/swarm-cloud` at
`develop` commit `6a10571e` and against live clouds on 2026-12-27; each one names where it came from.
Engine facts marked "measured" come from the Cedar spike (SUP-1240) on `@cedar-policy/cedar-wasm` 4.16.0.
PSI facts marked "measured" come from the PSI spike (SUP-1239, `spikes/psi/FINDINGS.md`, merged as
`f5ecdd5`) on `@openmined/psi.js` 2.0.6.

This document fixes the architecture of the Cohort Agent application: what it reuses from the
platform, what it builds, and what the three outcomes of the storyboard actually prove. Each
decision has an ADR in `docs/adr/` with the alternatives that were considered. Both stage-1 spikes
(SUP-1239 PSI, SUP-1240 Cedar) have reported; where this document relied on a default before the
spike, it now states the measured choice and the follow-up the spike left open.

Vocabulary used throughout:

- **Platform** — Super Swarm: confidential clouds on TEEs, the PKI Authority, Deployment
  Evidence at `/.well-known/swarm-evidence`, the marketplace and its gatekeeper. Not changed by
  this work.
- **Node** — one deployment of Cohort Agent in one organization's cloud. Five in the video:
  Pharma, Clinic, Lab A, Lab B, Lab C.
- **Peer** — another Cohort Agent node this node talks to. The Confidential Router is a **model
  dependency**, not a peer (section 5.3).
- **Perimeter** — the node's own cluster space. Data, raw notes, the MCP server and the model
  calls live inside it. Only typed A2A messages leave it.
- **Receipt** — a signed OpenTelemetry span. A session's receipts form a **bundle** that the
  `verify` CLI checks.
- **Organization pack** — the one Kubernetes Secret that differs between organizations
  (section 1).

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
  subgraph Labs["Lab A / Lab B / Lab C (cloud 2)"]
    LG[gate] --> LN[node]
  end
  PN -- "A2A over HTTPS, pinned" --> CG
  CN -- "A2A over HTTPS, pinned" --> LG
  CN <-- "PSI rounds (typed A2A)" --> LN
```

Every node runs the same images from the same listing version. The only thing that differs
between organizations is the **organization pack**, a Kubernetes Secret holding:

- the role and the dataset pointer;
- the Cedar policy set with the privacy officer's signature (section 4.5) and the officer's public key;
- the pinned cloud roots, each with its pin-time TEE quote verdict and the cached collateral
  (section 2.6) — for every cloud that hosts a peer **and for Pharma's cloud in every lab's
  pack**, because a lab verifies Pharma's root passport token by attesting Pharma (section 6);
- the approved digests, as a list keyed by (collecting-cloud API build, listing version), with
  the officer's signature over the list;
- the Confidential Router endpoint, its pinned root and approved digest, with the base path, the
  model name and the sampling settings;
- the Router API key, in the pack's **unsigned `credentials` sibling** rather than inside the
  signed `trust` section. The key lives in the pack and nowhere else — there is no separate
  listing parameter for it — but it is not under the officer's signature, because that section is
  archived verbatim into the session bundle and published with the recording, and a credential
  there is one nothing downstream may remove (SUP-1296, section 7.1).

Secrets enter Deployment Evidence as metadata only, so deployments in one cloud attest to one
digest per listing version, exactly as the marketplace gatekeeper expects
(`apps/swarm-marketplace-api/src/app/gatekeeper/gate-reconciler.service.ts:279-286`). The digest
also depends on the build of the cloud that collects the evidence (SUP-711, SUP-1241 item 4b),
and Pharma and Clinic must sit in different clouds. So the rule is **one digest per
(collecting-cloud API build, listing version)**, `approvedDigests` is a list keyed that way, and
the stand requirement is that both recording clouds run the same API build (SUP-1258), so that
in practice the header still shows one value. Lab C's patched build is another listing version
and therefore another digest in every cloud.

### 1.1 Containers in a node

| Container | Image | Role |
|---|---|---|
| `gate` | `ghcr.io/super-protocol/cohort-agent/gate` | Inbound gate. Target of the Ingress. Admits a caller only after verifying the caller's evidence host, digest and key binding (ADR-001). Serves `/.well-known/cohort-agent/identity.json` and the A2A Agent Card, both unauthenticated. Forwards admitted requests to `node` on localhost. |
| `node` | `ghcr.io/super-protocol/cohort-agent/node` | A2A server and client, handshake orchestration, Cedar boundary engine, egress gateway, passport issuer and verifier, PSI party, local agent, receipt signer. Listens on localhost only. |
| `records-mcp` | `ghcr.io/super-protocol/cohort-agent/records-mcp` | MCP server over the organization's synthetic notes. Present in every deployment, inert where the pack has no dataset. Reachable from `node` only. |
| `guardrails` | `ghcr.io/super-protocol/cohort-agent/guardrails` | NeMo Guardrails, running the input and output rails the privacy officer signed (ADR-010 §8). Binds localhost, has no container port and no Service, and reaches a model only through `node`'s loopback relay — `node` is what talks to the Confidential Router. Inert where the pack signs no rails, as `records-mcp` is where it has no dataset. The one Python image. |
| `dashboard` | `ghcr.io/super-protocol/cohort-agent/dashboard` | The console. Read-only view of the node's session state and receipts (ADR-009); with ADR-010, the OIDC client that signs the operator in and forwards authorized writes to `node` over loopback. |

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

- `verifyHostname` in `@super-protocol/swarm-attestation` (upstream `libs/swarm-attestation/src/verify.ts:22-84`): fetches the bundle, validates the chain, requires the chain root to be in the caller's trusted list, verifies the JWS, checks freshness with `maxBundleAge`, binds `certFingerprint` to `observedTlsFingerprint`, and with `requireHardwareBoundSigner: true` refuses a signer whose certificate was not issued against a hardware quote (`types.ts:176-201`).
- The verifier accepts a `fetcher?: typeof fetch` (`types.ts:180`, `verify.ts:99`). This is the hook that lets the application fetch the bundle over the very connection it will keep using.
- The marketplace gatekeeper is the reference consumer: `apps/marketplace-gatekeeper/src/app/evidence.service.ts:66-120` runs the check against a declared digest; `captureTlsFingerprint` (`:143-160`) observes the live leaf; `listeners.service.ts:185-194` and `:236-279` admit a caller on mTLS identity and then on the evidence verdict.
- Producers republish the bundle every 60 s (`apps/swarm-cloud-api/src/app/workers/ingress-sync/ingress-sync-worker.config.ts:6`).

### 2.2 What is reused, what is new

| Reused as-is | Reused as a pattern (re-implemented) | New |
|---|---|---|
| `verifyHostname`, `sha256Fingerprint`, `fingerprintsEqual`, `MemoryCache` | Verdict cache keyed by `host::expectedDigest` (`evidence.service.ts:44-59`) | Pinned channel: one undici `Agent` per peer whose `connect.checkServerIdentity` enforces the fingerprint captured on the first connection, passed as `dispatcher` to a `fetch` wrapper that is the verifier's `fetcher` **and** the A2A client's `fetchImpl` |
| `hexDigest` normalisation (`evidence.service.ts:130-140`) | Admit-then-forward split between a gate and a service (`listeners.service.ts`) | Policy-sourced trust: roots and approved digests come from the organization's signed pack, never from the peer, never recorded on first sight |
| Bundle types (`DeploymentEvidencePayload`, `VerifyOk`, `SignerBinding`) | | Identity document on the evidence host, and the key-binding check built on it |
| | | Symmetric handshake with the three outcomes and receipts for every step |

Explicitly **not** reused: the marketplace's root pinning in `gate-reconciler.service.ts:291-297`,
which records "the first chain observed from a cloud the organization connected" as the anchor.
That is trust-on-first-use. For peer clouds it is ruled out: a root enters a node's trust store
only inside the organization pack, signed by the privacy officer, after `cohort-agent policy
pin-root` has verified the root certificate's embedded TEE quote (section 2.6).

### 2.3 Outbound: before this node sends anything

The requester's half has to be started by something **inside the Pod**: `POST
/internal/handshake/initiate` on the node's localhost surface (SUP-1269), the same surface as
`/internal/identity`, with no route to it from the Ingress. It takes a peer *organization*, a
dataset and a proposal, and nothing else — where that organization is, what cloud it runs in and
which digests are approved for it stay the signed pack's answer — so starting a handshake this way
relaxes nothing below. The local agent calls it (SUP-1248); the dashboard does not, because the
dashboard is a read-only view of session state (1.1).

**"Inside the Pod" is not a preference, it is the only option, and that is a constraint on the
recording.** Measured on `cohort-dev` on 2026-12-27 (SUP-1269): a cluster space's tenant
credential carries no `pods/exec` and no `pods/portforward` while the space is published, and an
*unpublished* space's hostname is not routable from inside the cluster — so a peer cannot read its
evidence. A handshake between two deployments therefore needs both of them published, and nothing
outside either Pod can start one. Whatever begins the storyboard's first act has to be a decision
the node makes itself.

```mermaid
sequenceDiagram
  participant N as node (caller)
  participant P as peer gate
  N->>P: TLS connect (public CA), capture leaf fingerprint F
  Note over N: undici Agent pinned to F for the life of the session
  N->>P: GET /.well-known/swarm-evidence (pinned fetch)
  N->>N: verifyHostname(observedTlsFingerprint=F, trustedRoots=pack.roots[peerCloud], maxBundleAge=5m, requireHardwareBoundSigner=true)
  N->>N: hexDigest(payload.evidenceDigest) ∈ pack.approvedDigests[peer][cloudBuild]
  N->>P: GET /.well-known/cohort-agent/identity.json (pinned fetch)
  N->>N: identity.signature verifies with identity.keys.receipt; identity.hostname == peer; identity.evidenceDigest == observed digest
  Note over N: span handshake.peer.verified {F, digest, root, signerBinding, identityHash}
```

Every step is a receipt span (section 7). Failure at any step is **BLOCKED** and the session
never sends an A2A message. Because the fetch and all later traffic share the pinned dispatcher,
there is no window in which the server behind the hostname can change between check and use: a
rotated certificate fails the pin, the dispatcher is discarded, and the handshake starts over
from the TLS step. This closes the gap the marketplace gatekeeper has, where
`captureTlsFingerprint` opens one socket and `verifyHostname` fetches on another.

The pin is an undici `Agent` (a `Dispatcher`), not a `node:https` agent: Node's global `fetch`
accepts `init.dispatcher` and nothing else. `@a2a-js/sdk` 1.3.0 takes `fetchImpl?: typeof fetch`
on its client, so the same pinned fetch carries every A2A request. Agent Cards therefore
advertise JSON-RPC over HTTPS only — a gRPC transport would bypass `fetchImpl` and the pin with it.

Parameters, all from the organization pack with these defaults: `maxBundleAge` 5 minutes
(producers republish every 60 s; the marketplace default is 15 minutes), verdict cache 30
seconds, `requireHardwareBoundSigner: true` for every Cohort Agent peer, without a switch.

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
  C->>G: POST /a2a/handshake/hello {callerHost, callerKeyId, callerPolicyHash, callerPolicySigner, exchangeRequestHash}
  G-->>C: {nonce, calleeHost}
  par caller verification
    G->>G: outbound check of callerHost (2.3): roots, hardware-bound signer, freshness, digest ∈ approved, identity.json lists callerKeyId
  end
  C->>G: POST /a2a/handshake/prove {nonce, exchangeRequest, jws over JCS({nonce, calleeHost, callerHost, exchangeRequestHash}) by callerKey}
  G->>G: verify jws with the key from identity.json; nonce single-use, 60 s
  alt attestation failed
    G-->>C: BLOCKED {stage, reason}
  else attested
    G->>N: exchangeRequest (AuthZEN) + caller identity
    N->>N: pre-checks (schema, entity presence) then Cedar evaluate against own policy set
    N-->>G: decision + diagnostics (+ counter-proposal, once) | error
    G-->>C: ADMITTED {passport} | DECLINED {cedar diagnostics} | ERROR {stage}
  end
```

The hello carries the exchange request's **hash**, and the request itself travels with the
proof (implemented in SUP-1242, a refinement of the shape first drawn here). The gate recomputes
the hash from the body and refuses a body that is not the one the hello announced. Then "BLOCKED
means no exchange request body was received" is true by construction rather than by convention,
and the gate cannot hold a request body for a caller it has not verified. The gate also runs the
caller verification before it mints the nonce: one round trip of latency buys a caller that
failed attestation never holding a nonce at all.

The caller's **client identity key** is generated inside the attested workload at start-up
(WebCrypto ES256, non-extractable) and bound to the caller's evidence by publication: the
caller's own gate serves `identity.json` on the hostname whose TLS leaf is in the caller's
Deployment Evidence. Which container generates it is not a detail: **`node` does** (SUP-1242
review). `node` is the A2A client, the handshake orchestrator and the receipt signer (1.1), and
a non-extractable key cannot cross a container boundary — a key generated in the gate could
not sign a single proof or receipt. `node` serves the signed document to the gate on localhost
(`GET /internal/identity`) and the gate publishes it unchanged; the gate holds no key material
at all, and it verifies the document on the way through so a node that signs with a key it does
not publish is caught once rather than by every peer in turn. The gate of the callee fetched that document over a channel pinned to that
leaf. Whoever can serve on that hostname is, by the platform's own claim, the deployment the
evidence describes. An application owns its `/.well-known/` space (only
`/.well-known/swarm-evidence` is intercepted by the platform), and the chart must serve the
identity path and the Agent Card **unauthenticated**: on `analyst-stand` that path currently
answers with the oauth2 proxy's 302, which would fail a handshake in a way that looks like an
attestation failure. Measured again on `cohort-dev` (SUP-1242, 2026-12-27): of its two attested
deployments, one answers `404` on `/.well-known/cohort-agent/identity.json` and the other `403` —
neither is a Cohort Agent node, so both verdicts are correct, but the `403` is the hazard itself,
and a handshake cannot tell a gateway's refusal from a node that publishes no keys.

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

### 2.5 The outcomes

| Outcome | Where it is decided | What reached the callee |
|---|---|---|
| **BLOCKED** | Attestation stage, on either side (2.3 or 2.4) | Handshake metadata only: hostnames, key id, policy hash, the exchange request *hash*. No A2A task message, no exchange request body is evaluated. "0 bytes" in the video means zero bytes of payload; the receipts say exactly what was exchanged. |
| **DECLINED** | Boundary stage: both sides attested, Cedar on at least one side returns Deny for the proposal and for the one counter-proposal | The exchange request. No data. |
| **ADMITTED** | Both sides attested, both engines permit | A passport scoped to the admitted request; the session proceeds over the pinned channel |
| **ERROR** | A pre-check or the engine failed on either side: schema violation, principal or resource missing from the entity set, Cedar evaluation errors | Nothing further. An error is never rendered as a boundary decision; the storyboard never shows it, and if it happens during recording the take is stopped. |

### 2.6 Root pinning is a signed policy decision

`cohort-agent policy pin-root <cloud-hostname>` fetches `/.well-known/swarm-evidence` of the peer
cloud's control plane, takes the chain root, and verifies the TEE quote embedded in the root
certificate's `0.6.9.42.840.113741.1337.6` extension together with the `1.3.6.1.3.8888.4`
network-type extension — the same checks the Chrome extension runs in
`apps/swarm-chrome-extension/src/utils/root-tee-evidence.ts:354` with
`@super-protocol/attestation-wasm` (both roots observed today carry both extensions, with
network type `trusted`). The verified root PEM, its fingerprint, the quote verdict, the
**collateral used** and the operator's identity go into the organization pack, which the privacy
officer signs. `verify` re-checks the quote from the cached collateral, so it needs no network. A
node refuses to start with an unsigned pack. There is no code path that adds a root at runtime.

### 2.7 Known platform gaps and whether the video needs a follow-up

| Gap | Fact | Needed for the video? | Follow-up |
|---|---|---|---|
| `swarm-attestation` does not verify `rootCaTeeQuote` client-side | README of the library; the bundle field carries the sentinel `{"status":"not-implemented"}` on every live host checked; the real quote is in the root certificate extension (`trust-and-attestation.md`, "The root of trust") | **Yes**, for the line "chain verified to the TEE root". Closed on the application side: `pin-root` verifies the root's embedded quote with `@super-protocol/attestation-wasm`, and `verify` re-runs that check from the collateral cached in the pack. **Measured 2026-12-27 (SUP-1242):** `cohort-dev`'s root is an **Azure** TDX quote (`TEE_EVIDENCE_TYPE_INTEL_TDX_AZURE`), so the verdict depends on Microsoft Azure Attestation — nothing else proves the paravisor is Azure's, because Microsoft publishes no measurement for it. All nine policy clauses pass on it: quote integrity, cert-chain revocation, TDX and QE TCB severity, MAA compliance, paravisor not in debug, measurement signed in Super Protocol's registry (`70910a3a1fb665a2d8702e3ddfc11454904ca6d983ab50808c4be898e24eea3a`), report data bound to the root's public key, network type `trusted`. | Platform: a `quoteVerifier` injection point in `verifyHostname` so every consumer gets it. Filed by the CTO as a swarm-cloud issue; not blocking. |
| Hardware-bound signer floor | On 2026-12-27 `verifyHostname` reports `signerBinding.hardwareBound: false` (chain length 2, leaf `CN=Super Swarm Evidence Subroot CA Level 1`, no challenge extension) for `azure-test.swarm.superprotocol.dev`, `analyst-stand.conf-apps.superprotocol.dev`, `azure-prod.swarm.superprotocol.dev` and `api.router.superprotocol.com`; `true` (`sev-snp`, `quote`, chain length 3, leaf `CN=evidence-signer.swarm.local`) for `qwen-92c2c889.swarm.superprotocol.dev` and `release.swarm.superprotocol.dev` (`tdx`). Both of those are cloud hostnames serving `ControlPlaneEvidence`: **no application deployment has been observed hardware-bound yet**, and the `tdx-azure` challenge has not been seen live on any of our clouds. azure-test runs sp-vm `477.0.0` and API `build395` (develop `50bb45a2`, 2026-11-12), below the floor of sp-vm `build-488-release` and API `develop` `6d36444` (`keys-and-certificates.md`, "Minimum node image"). **Updated 2026-12-27 (SUP-1242 against SUP-1262's `cohort-dev`, sp-vm `build-523-release`):** two statements in this row are now out of date. `tdx-azure` **has** been seen live, and it has been seen on **tenant** hostnames: `cohort-dev-s3.conf-apps.superprotocol.dev` and `cohort-dev-s3-console.conf-apps.superprotocol.dev` both serve `DeploymentEvidence` whose signer reports `{challengeType: 'tdx-azure', kind: 'quote', hardwareBound: true, teeEvidenceEmbedded: true}` and pass `requireHardwareBoundSigner: true` with observed channel binding against `cohort-dev`'s root (`sha256/GFgwpLXZNCso9j7MnELufsraMtgbiJBWGFTjdoJA3Q8`). Both attest to the same digest `1eb69841c355d2e493c6a5f0b2a3bda010547f7bd76ec464a05e2e8775f5538e`, as one listing version in one cloud should. So an application deployment **has** now been observed hardware-bound. | **Yes.** With `requireHardwareBoundSigner: true` every handshake on today's azure-test is BLOCKED. | SUP-1258 (DevOps, stage 3): two fresh recording clouds from `build-523-release` with the API at or after `6d36444`, same API build in both; check `hardwareBound: true` on the control plane **and on one tenant hostname** before deploying anything. The spend is Denis's decision and is posted there. azure-test stays as it is. |
| Node-local attestation API not implemented | No handler for `/v1/attestation/request` in `apps/swarm-node/src` | No. Identity-by-publication (2.4) is sufficient for the storyboard's claims. | Platform roadmap (SUP-637). When it lands, `identity.json` gains a `NodeRequestEnvelope` over the client key and `verify` gains a quote-level binding. |
| Nothing outside a Pod can start a handshake | Measured on `cohort-dev`, 2026-12-27 (SUP-1269). A cluster space's tenant credential carries `get list watch` and no `pods/exec` or `pods/portforward` while the space is published, and an unpublished space's hostname is not routable from inside the cluster, so a peer cannot read its evidence. The two states do not overlap: a handshake needs both deployments published, and then neither `/internal/handshake/initiate` nor any other in-Pod surface is reachable. Observed end to end — with the Clinic unpublished and Lab A published, the Clinic verified Lab A (strict, hardware-bound, digest approved, identity verified), evaluated its own boundary, sent the hello, and Lab A's gate refused it because the Clinic's own hostname was not routable. | **Yes.** Something has to begin the first act, and the recording cannot exec into a node. | SUP-1248's local agent is the answer by design: the node decides to act. Until it exists, a deployed node pair can be attested and cannot shake hands. Needs a CTO decision on which it is — the local agent, or a trigger the officer signs into the pack. |
| A deployed node's receipt bundle cannot be read from outside its Pod | The receipt store is written under `COHORT_RECEIPTS_DIR`, an `emptyDir` in the chart (SUP-1269), and the tenant credential of a published space grants `pods/log` and nothing that can read a file. | **Closed in SUP-1250.** | The node publishes its own part and the gate serves it unauthenticated at `/.well-known/cohort-agent/receipts/<session-id>/`; `verify --from <hostnames>` assembles the parts (section 7.1a). No declared storage: the store stays an `emptyDir`, because a dependency and a credential for no claim the video makes is a cost with no return. |
| `@swarm-cloud/swarm-attestation` is `private: true`, not published; swarm-cloud is an INTERNAL repository with license "Other" | `libs/swarm-attestation/package.json`; repository metadata | Yes, to build at all. | Decided 2026-12-27 (SUP-1260): the verifier library is released under Apache-2.0 as `@super-protocol/swarm-attestation`. SUP-1259 (DevOps, stage 2, in progress): publish with OIDC trusted publishing, copied from `build-swarm-cli.yml`. Closed 2026-12-28: published as `@super-protocol/swarm-attestation@0.1.0` (SUP-1259) and consumed from npm, the vendored copy deleted (SUP-1271). |
| Confidential Router signer is not hardware-bound | `api.router.superprotocol.com` runs on `azure-prod`, frozen production on `build395` | Handled by design, not by a roll: the Router is a model dependency with the hardware-bound requirement waived (section 5.3). | None for the video. A production roll of azure-prod is not requested for a demo. |
| Cluster-scoped RBAC is not attested | `deployment-evidence.md`, "It is not proof that nobody anywhere can enter the pods" | No; stated in the threat model (section 9). | None. |

## 3. Decision 2 — Stack (ADR-002)

TypeScript on Node 22 LTS, NestJS for `gate`, `node` and `records-mcp`, Next.js 15 for the
dashboard, pnpm workspaces with Nx, Biome, vitest — the swarm-cloud conventions, so the
Developer, the CI recipes and the review checklist carry over, and so `@super-protocol/swarm-attestation`
is consumed in its native language.

| Concern | Library | Version pinned at design time | Why |
|---|---|---|---|
| Evidence verification | `@super-protocol/swarm-attestation` | `0.1.0` from npm, Apache-2.0 (published 2026-12-28 from swarm-cloud `develop` `6144abe9`; the vendored copy it replaced was `6a10571e`, same verifier source — SUP-1271) | The platform verifier; the only honest way to say "we verify Deployment Evidence" |
| Root TEE quote | `@super-protocol/attestation-wasm` 0.1.1, `@super-protocol/attestation-common` 0.1.1 | npm, both Business Source License 1.1 (`package.json` mislabels it `BSL-1.0`, fix in SUP-1263) | What the Chrome extension uses; confined to `pin-root` and `verify`, never imported by the runtime images (SUP-1260) |
| Boundaries | `@cedar-policy/cedar-wasm` 4.16.0 (Cedar language 4.7) | Apache-2.0 | Official Cedar engine compiled to WASM; SUP-1240 measured 189 ms cold start, 2.1 ms per decision, 0.73 ms with the set pre-parsed, deterministic across machines |
| PSI | `@openmined/psi.js` 2.0.6, `DataStructure::Raw`, cardinality mode (`revealIntersection = false`) | Apache-2.0 (npm, lockfile integrity `sha512-ZJVe0A…`) | Decided by measured numbers in SUP-1239 (5.4): the only candidate with a Node binding and a protocol-level cardinality-only mode; correct at 10k and 100k; `Raw` rather than the default GCS because of two measured GCS defects. APSI 2.0.0 is ~24× faster but its receiver always learns which of its items matched; private-join-and-compute cannot complete 10k × 10k as shipped |
| Passport, JWS | `jose` 6.x, `@peculiar/x509` | MIT | Already peer dependencies of the verifier |
| Receipts | `@opentelemetry/api` 1.10, `@opentelemetry/sdk-node` 0.303 | Apache-2.0 | Standard SDK; standard OTLP JSON on disk |
| A2A | `@a2a-js/sdk` 1.3 | Apache-2.0 | The reference JS SDK of the A2A project; `fetchImpl` carries the pinned channel |
| MCP | `@modelcontextprotocol/sdk` 1.32 | MIT | The reference SDK |
| HTTP pinning | `undici` (Node's bundled fetch implementation) | MIT | `Agent` with `connect.checkServerIdentity`, passed as `dispatcher` |
| Model | Confidential Router, OpenAI-compatible `/v1` | production: `qwen/qwen3-coder-next` | Already in production; checked as a model dependency (5.3) |

Deviations from "NestJS everywhere": `verify` is a plain Node CLI (no DI container, so it stays
auditable and starts fast); the PSI binding is a thin package around the chosen library with no
framework dependency so the WebAssembly binding can be swapped for a native one later (the
follow-up SUP-1239 left open, 5.4) without touching the node.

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
    passportKMin: Long,          // floor delegated in the passport scope
    passportKMax: Long           // utility ceiling delegated in the passport scope
  };

  action Exchange appliesTo { principal: [Agent], resource: [Dataset], context: ExchangeContext };
  action RunPsi   appliesTo { principal: [Agent], resource: [Dataset], context: ExchangeContext };
  action Delegate appliesTo { principal: [Agent], resource: [Agent],   context: ExchangeContext };
}
```

This schema parses and validates on cedar-wasm 4.16.0 with zero errors and zero warnings,
unconstrained `forbid` policies included (measured, SUP-1240).

The exchange request is the **context** of a Cedar request, not an entity: it is per handshake,
hashed, and never stored as an entity in either engine. The entities are slow-changing facts
each organization holds about itself and about its approved peers (their trust domains come from
the pack). The `Agent` principal is the **stable** identity
`spiffe://<trust-domain>/cohort-agent/<role>/<digest12>`, and since SUP-1428 it is *derived* rather
than merely derivable: the set a decision is taken against is the **signed entity store plus one
`Cohort::Agent` per approved `(hostname, digest)`**, synthesized at load time from the trust in
force (ADR-003, amendment). So the principal of an admitted request is always an entity the trust
already approves, approving a version on the console takes effect at the next handshake with nothing
re-signed, and a listing re-pin cannot strand an entity store that restates digests it cannot know.
The per-process `instance` segment of a node's SPIFFE ID (section 6) is not part of the principal.

What the signed store keeps is what only the officer can say and what a re-pin does not move: one
`Cohort::Organization` per approved trust domain — the parent of every agent derived for it — the
datasets, and the attribute classes. The **role** of a trust domain is in the officer-signed trust
section, `trust.boundary.role` for this deployment and `trust.peers[].role` for a peer, and it is
the `role` attribute each derived agent carries.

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

// Running the protocol is a crossing of its own, so it is a decision of its own (SUP-1274).
@id("clinic-psi-run")
permit (
  principal,
  action == Cohort::Action::"RunPsi",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "psi-cardinality"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
forbid (principal, action, resource) when { context.rawRecords };

@id("clinic-no-free-text")
forbid (principal, action, resource) when { context.freeText };

// Passport scope, as policy. Present in every organization's set.
@id("within-passport-ceiling")
forbid (principal, action, resource) when { context.minSampleSize > context.passportKMax };

@id("within-passport-floor")
forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };
```

Lab B's variant of `clinic-aggregates` has `context.minSampleSize >= 50`. The DECLINED scene has
two legs, both decided by the engine:

1. Clinic proposes `minSampleSize: 10`. Lab B's engine: no matching permit (`clinic-aggregates`
   requires 50). This is the line on screen.
2. Lab B counter-proposes `minSampleSize: 50`. Clinic's engine: `clinic-aggregates` would permit
   (50 ≥ 10) but `within-passport-ceiling` forbids, because the passport Pharma issued carries
   `kMax: 20` — a feasibility answer suppressed below 50 is useless to Pharma. Diagnostics name the
   forbid.

Without the two passport forbids, Clinic's set **permits** 50 (measured, SUP-1240), which is why
they are part of the design and not prose.

### 4.3 AuthZEN request shape at the handshake

```json
{
  "subject":  { "type": "agent", "id": "spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e",
                "properties": { "instance": "i-01" } },
  "action":   { "name": "exchange" },
  "resource": { "type": "dataset", "id": "clinic-records" },
  "context":  {
    "outputKind": "range", "minSampleSize": 10, "roundingWidth": 20,
    "attributeClasses": ["dx.c50", "biomarker.x.presence", "age.band"],
    "rawRecords": false, "freeText": false, "purpose": "cohort-feasibility",
    "passportDepth": 1, "passportKMin": 10, "passportKMax": 20
  }
}
```

The response is AuthZEN's `{ "decision": boolean, "context": { "reason_admin": { "cedar": …diagnostics… } } }`.
The mapping to Cedar is a **closed table**, not a transform: `{ "exchange": Cohort::Action::"Exchange",
"run-psi": Cohort::Action::"RunPsi", "delegate": Cohort::Action::"Delegate" }` for `action.name`
and `{ "agent": Cohort::Agent, "dataset": Cohort::Dataset }` for `subject.type` / `resource.type`;
an unknown name is an error. The table is versioned with the schema, because `exchangeHash` is
taken over the AuthZEN JSON and a change in the mapping would not move it. The request is
canonicalised with JCS (RFC 8785) and its SHA-256 is the `exchangeHash` that appears in the
handshake proof, the passport and the receipts.

### 4.4 Both sides evaluate the same request, fail-closed in application code

Each side evaluates the identical canonical request against **its own** policy set and entities.
The requester evaluates before sending ("would I accept my own proposal under my policy?") and
the responder evaluates on receipt. A responder may return at most one counter-proposal (only
`minSampleSize` and `roundingWidth` may move, only upward); the requester evaluates it once.

One exchange is decided more than once. `Exchange` is decided at the handshake; `RunPsi` is decided
before a private set intersection runs on the admitted exchange, by both sides again — the client
before round 1 leaves and the responder before it prepares its half (SUP-1274). The document is the
admitted request with the action swapped for `run-psi` and `outputKind` for `psi-cardinality`, and
nothing else moved, so the run is decided under the scope the exchange was decided under and
`verify` can rebuild it from the bundle. An ALLOW is what puts `psi-cardinality` into the session
scope the egress gateway reads before it passes a `LabRequest` or a `PsiRound`; a DECLINED leaves
the exchange admitted, no round emitted and no `psi.run` receipt. Each evaluation writes
`handshake.policy.evaluate` with `cedar.action`, which is what tells the two apart.

Cedar itself is not fail-closed in the way a reader might assume: a principal absent from the
entity store evaluates as an entity with no attributes, and these policies never dereference
`principal.*`, so the request is **allowed** (measured, SUP-1240). `packages/boundary` therefore
runs explicit pre-checks before the engine — request schema validation, presence of the principal
and the resource in the entity set, known action and types — and after evaluation refuses when
`diagnostics.errors` is non-empty. Any of these failures is an **ERROR** outcome with a receipt,
never DECLINED: a configuration bug must not appear on screen as a privacy decision. Only a
genuine Deny from the engine is DECLINED. There is no default-allow anywhere.

### 4.5 Policy versioning, human signature, hashing

A policy set is a directory:

```
policies/<org>/
  schema.cedarschema
  *.cedar
  entities.json           # organizations, datasets, attribute classes — no agents (SUP-1428)
  policy-set.json         # version, author, approvedBy, approvedAt, cedarLangVersion, files with sha256, meaningHash
  policy-set.sig          # JWS (ES256) by the privacy officer over JCS(policy-set.json)
```

Two hashes, with different jobs:

- The **officer signs the file manifest** (`policy-set.json`), because a human should sign what
  they read.
- `policy.hash`, the value that travels in handshakes, passports and receipts, is the **meaning
  hash**: SHA-256 over JCS of Cedar's own policy AST, the schema JSON and `cedarLangVersion`
  (4.7 with cedar-wasm 4.16.0), as the spike computes it. Formatting, comments and line endings do
  not move it; any change in meaning does. `policy-set.json` records it as `meaningHash`, so the
  signature covers it too.

The officer's public key is in the organization pack; the node refuses to start on a missing or
invalid signature or on a `meaningHash` that does not match what it computes, and records
`policy.loaded` as its first receipt. The policy set is **not** in Deployment Evidence (it lives
in the Secret). The attested code states what it loaded, in a signed receipt. That is the right
layering: the platform attests the code, the code attests its configuration.

## 5. Decision 4 — A2A messages and the egress gateway (ADR-004)

### 5.1 Messages that cross the boundary

All cross-boundary traffic is A2A (`@a2a-js/sdk`) with **DataPart only**. The Agent Card is served
by the gate at the SDK's well-known path, unauthenticated, advertising JSON-RPC over HTTPS only,
and lists exactly these schemas (JSON Schema 2020-12, `additionalProperties: false`, in
`packages/schemas/a2a/`). Every payload names its own schema in a required `messageType` const, so
the receive side identifies a message instead of trying each schema in turn, and a payload that
names no advertised schema is dropped without being matched against any of them (SUP-1244):

| Schema | Direction | Content |
|---|---|---|
| `HandshakeHello`, `HandshakeProve`, `HandshakeDecision` | both | Section 2.4. Handshake endpoints are part of the recorded traffic (section 7.1). |
| `CohortCriteria` | Pharma → Clinic | `criteria: [{ id: enum, op: enum, value: enum|range }]`, `attributeClasses`, `purpose` |
| `LabRequest` | Clinic → Lab | `attributeClass` (one), `cohortHandle` (opaque id), PSI parameters, passport chain |
| `PsiRound` | Clinic ↔ Lab | Protocol name, round number, opaque protocol bytes (base64), sizes **not** included |
| `CohortResult` | Clinic → Pharma | `cohortSize: { kind: "range", low, high, width } | { kind: "suppressed", k }`, `dropoutFactor: { criterionId: enum, share: range }`, `provenance: { psiResultHash?, policyHash, receiptSpanIds }` |

The requester of an exchange is the PSI client and therefore the side that learns the cardinality
(SUP-1246), so the result travels **Clinic → Pharma** and not Lab → Clinic → Pharma: a laboratory
answers a `LabRequest` by standing its responder half up and then answers one `PsiRound`, and
learns no count to report (section 5.4). The Clinic's `CohortResult` is a message of its own, on a
session the Clinic opens to Pharma, because the request it answers was acknowledged long before
there was anything to say.

A SHA-256 has two spellings on the two halves of the protocol and both stay (Q15). Handshake and
platform-evidence documents write one as `sha256/<base64url>` (`sha256Schema`); A2A messages and
receipt attributes write 64 lower-case hex (`common.schema.json#/$defs/sha256`). They are the same
32 bytes in two framings, and `admittedSessionOf` is the **one** conversion point, with
`hexDigest` — a second converter anywhere else is how two components start comparing two spellings
of one digest and reading the mismatch as tampering.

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

A pure function bounds one answer, not a sequence of answers: repeated queries with shifted
criteria can compose into more than any single range reveals. `apps/node` keeps a per-requester,
per-dataset **session budget** (number of `CohortResult` messages per passport chain and per
day), outside the egress function, and the threat model says so (section 9).

The one-line Lab C patch lives here, in `packages/egress/src/rules/k-threshold.ts`, and that is
what makes Lab C's digest differ.

### 5.2a What starts a session on a real deployment

Nothing outside a Pod can reach `/internal/*` on a published cluster space, and an unpublished
space's hostname is not routable in-cluster — measured on `cohort-dev` in SUP-1269. So the only
thing that can begin the first act is a decision the node makes itself: an officer-signed trigger
in the pack would put a runbook step inside a signed trust document, and an operator endpoint on
the gate would reopen the surface the gate exists to close.

The node that holds a **study brief** is therefore the requester (`CohortDriverService`,
SUP-1248). It acts on the mandate the pack already carries and takes no new parameter: on start it
waits until its own gate and the gate of each organization the brief is addressed to serve
`/.well-known/cohort-agent/identity.json` — a deployment that is not serving yet is a retry, not a
failure — then attests the peer, evaluates its own proposal against its own boundary, handshakes,
and on ADMITTED sends the `CohortCriteria` through the egress gateway. The brief names the
organizations it is put to because a pack says where a peer is and which digests are approved for
it, and nothing in it says which peer holds the dataset a brief names.

The probe is on that document and not on `/.well-known/swarm-evidence` because the evidence path is
answered by the platform ingress in front of the application: it keeps answering while the cluster
space is unpublished and while nothing is serving behind it, so it was true almost immediately and
said nothing about whether a handshake could succeed (SUP-1279, measured on `cohort-dev`: evidence
200 and `identity.json` 404 on the same host in the same second). And because a probe can only be
true of a moment, the same readiness window covers the handshake: a refusal whose reason is one of
`ENVIRONMENT_REASONS` is asked again until the window runs out, with the channel discarded between
attempts so each one re-pins. Those refusals are the environment's answer and not the peer's;
everything the handshake exists to produce — a DECLINED from either engine, an unapproved digest, an
identity document that does not verify, a rotated leaf — is final on the first one.

The set is not only the refusals that got no answer. `evidence.stale` is in it because the platform
pauses re-signing a cluster space's evidence while the space is unpublished and resumes a few
seconds after it is published again, so a space that has just been published serves for that moment
the bundle it last issued before going dark — measured on `cohort-dev` as an age equal, to the
second, to the length of the unpublish, with the bundle fresh again ~30 s later (SUP-1281). Its
opposite number is `evidence.issued-in-future`: the platform verifier reports both freshness
failures at the same `jws` stage, and they are separate `AttestationReason` codes here precisely so
that a bundle the producer has not re-signed yet can be retried while a bundle whose timestamp runs
ahead of the verifier's clock stays final.

Two things follow from the 15-second headers timeout of the pinned channel. A `CohortCriteria` is
**acknowledged at once** and the Clinic's agent runs off the request: a run is one planning call
plus a model call per note, and a caller that waited for it would time out after the
allow receipt had already been written. And the answer therefore travels as a **message of its
own**, over a session the Clinic opens in the other direction — the same path it uses to reach a
laboratory — because by the time there is something to say the caller holds no open request.

An inbound `CohortCriteria` is bound to what this node admitted, as a `PsiRound` is: the caller
host and the session id come from the gate's envelope, the exchange hash from the message, and they
are compared against the agreement the responder recorded when its own engine permitted it
(`AdmittedExchangeStore`). An exchange hash names a proposal and not a peer, so without that any
admitted organization could make this node read its notes for an exchange it never agreed to. The
session id binds on first use rather than from the start, because the gate issues it after the
node's decision; a caller that handshakes again has one current agreement, not two.

What the agent concluded reaches the screen through the one session document
(`GET /internal/session`, section 7 of ADR-009): `SessionViewService` reads the node's own session
state for the conclusion, the typed assessment and the sponsor's verdict, and its receipts for
what they count. The exact cohort count is in that document and in no other — the status a gate
publishes is the reduced one.

### 5.2b The laboratory leg reaches every laboratory, and one of them runs

When the Clinic's agent concludes `needs-lab`, the Clinic puts the **same** proposal to **every**
laboratory its pack names, in pack order, one handshake at a time (`CohortDriverService`,
SUP-1282). The outcome of each is a `handshake.outcome` receipt carrying that peer's hostname and
this exchange's hash, so the three scenes of section 9 are three records of one question being
answered by three boundaries — Lab A ADMITTED, Lab B DECLINED at the counter-proposal, Lab C
BLOCKED at the digest — and `verify` step 10 reads all three with their reasons out of one
recording. Until SUP-1282 the driver stopped at the first laboratory that completed a run, so with
Lab A first in the pack the other two were never contacted and those scenes would have had to be
driven by hand.

**Sequential, not concurrent.** Each laboratory is a separate handshake over its own pinned
channel, so concurrency would buy latency and nothing else, while it would cost the one thing the
recording needs: outcomes that appear in the pack's order, which is the order the storyboard
narrates them in. A failure against one peer does not stop the others either way. Concurrency is
reconsidered only if a cohort's pack ever names enough laboratories for the wall clock to matter;
at five organizations it does not.

**Every handshake, then the data leg.** The two are separate passes over the pack, in that order
(SUP-1277). The board's act is derived from what the session has done, so a run started between one
laboratory's outcome and the next one's moves the Clinic's screen off the three outcomes before two
of them exist — section 9's scene, filmed by SUP-1252, would show one card and then an exchange.
Deferring the leg costs nothing: it still goes to the first laboratory that is ADMITTED and
completes a run, the chain each handshake presented is still held (`presentedChain` keeps 64), and
an admitted session lives 15 minutes, which three handshakes do not come close to spending. The
receipt order is the assertion — every laboratory's `handshake.outcome` precedes the first
`PsiRound` that crossed.

**One data leg, and one result.** The `LabRequest` and the two `PsiRound` messages go to the first
laboratory that is ADMITTED *and* completes a run, and to no other. A second ADMITTED laboratory is
handshaked, gets its outcome receipt, and is sent nothing: the cohort is the one thing in the run
derived from the Clinic's own record references, and a blinded copy of it to a laboratory that
cannot change the answer would be an exchange with no question behind it. Its admitted session is
left to expire with the gate's session TTL. A laboratory that admits the exchange and then fails —
a refused `LabRequest`, a responder that does not stand up, a run that does not complete — is not
the one that answered, so the leg is offered to the next ADMITTED laboratory instead. Exactly one
`CohortResult` therefore reaches Pharma per exchange, which is what the session budget above and a
sponsor's one-verdict expectation both assume.

### 5.3 MCP stays inside; the Confidential Router is a model dependency

`records-mcp` exposes `search_notes`, `read_note`, `list_cohort_candidates` and — since
ADR-010 §5.3 — `list_datasets` over MCP to `node` on the Pod network only. The first three read
notes and refuse on a deployment with no dataset bound; the fourth lists the descriptors of the
image's corpus so the operator console can bind one, and answers on a deployment with none. Raw notes flow `records-mcp → node → Confidential Router` and back; nothing
from that path is addressable by the egress gateway except through `CohortResult`.

The Confidential Router (`https://api.router.superprotocol.com/v1`, model `qwen/qwen3-coder-next`)
is checked before the first completion with the same pinned channel, pinned root, approved digest
and freshness checks as a peer, but it is **not a peer**: `requireHardwareBoundSigner` is waived
for the model endpoint only, because it runs on `azure-prod`, frozen production whose evidence
signer is not hardware-bound today, and a production roll is not requested for a demo. The
observed `signerBinding` goes into every `agent.model.call` span and `verify` prints
`model endpoint signer: not hardware-bound` for it. The voice-over may say the model is reached
over a verified confidential endpoint; it may not say the model endpoint is attested like the
labs (section 9). The endpoint's base path, the model name and the sampling settings are in the
pack's signed `trust.model` section, because the reproducibility claim is about them. Five Router
API keys, one per deployment, are minted by a human under a normal Router account (SUP-1241) and
travel only in the organization pack — in `credentials.modelApiKey`, an unsigned sibling of `trust`
and not inside it. They sat inside `trust.model` until SUP-1296: `SessionBundleService.recordTrust`
copies the signed trust section into `trust/<organization>.approved-digests.json` verbatim and
`verify` re-checks the officer's signature over those bytes, so the receipt bundle of any node with
a model dependency carried the live key and nothing downstream could strip it. Leaving the key
unsigned costs nothing it was buying: whoever can rewrite that Secret has already compromised the
deployment, and what the officer approves about the model is the endpoint and the sampling.

A second difference came out of building it (SUP-1248), and it is a difference in kind rather
than a second waiver: **the Router serves no identity document**.
`/.well-known/cohort-agent/identity.json` is this application's document, and the Router does not
run this application. So `verifyModelEndpoint` stops at the platform's own evidence and answers
with a `VerifiedEndpoint` — the TLS leaf, the bundle, the root, the signer binding and the
approved digest — which carries no identity and therefore cannot be mistaken for a peer anywhere
the type is read. A Cohort Agent peer that served no identity document is still BLOCKED.

What runs inside the perimeter is in `docs/local-agent.md`: the three MCP tools, the committed
prompts, the typed plan and findings, the sampling settings the recording is reproducible under,
and the three layers that keep the agent's own prose off the boundary. The division of labour is
the point — the model reports members of a closed vocabulary, and the node *computes* the
decision (`agent.conclusion`) from the coverage of the requested attribute classes, so "biomarker
X is not in these records, a laboratory is needed" is arithmetic over typed findings rather than
a sentence a model wrote. How much is read is the node's as well: a corpus that fits one tool
answer is read whole and the plan's narrowing applies above that limit, and how many notes go in
one extraction prompt is a constant of the agent rather than a field of the plan (SUP-1280).

### 5.4 PSI party — the measured configuration (SUP-1239)

Everything in this section is measured, not quoted: `spikes/psi/FINDINGS.md` (SUP-1239, PR #3,
merged as `f5ecdd5`), on `sp-agent-house` (8 vCPU), two containers on a private bridge network,
every protocol byte over mutually authenticated TLS 1.3, every run checked against a known
intersection. `packages/psi` implements `PsiParty` with exactly this configuration.

- **Library.** `@openmined/psi.js` 2.0.6 from npm (Apache-2.0, pinned by the lockfile integrity
  hash): ECDH-PSI over NIST P-256, WebAssembly. It is the only candidate with a Node binding and
  the only one with a protocol-level cardinality-only mode. Microsoft APSI 2.0.0 answers
  10k × 10k in ~1.2 s against ~29 s here, but its receiver always learns *which* of its own items
  matched, so `outputKind: "psi-cardinality"` would be the application discarding data it was
  handed — a courtesy, not a protocol property — and it needs a C++ sidecar in the attested image.
  Google private-join-and-compute cannot complete a 10k × 10k run as shipped (its reference CLIs
  hit gRPC's 4 MiB default message limit) and its `master` has not compiled since 2026-12-17.
- **Container: `DataStructure::Raw`, not the library's default GCS.** Two GCS defects were
  measured: `GCS::Create` computes `hash_range = n² / fpr` as `int64_t` and overflows above
  96,038 inputs at `fpr = 1e-9` (so 100k × 100k does not run with GCS at that rate), and with a
  small server set against ≥ 43,000 client inputs the Golomb coder writes out of bounds — a trap
  in WebAssembly, a heap overflow in a native build. `Raw` has no false positives and no `fpr`,
  costs no time, and costs ~40% more bytes, all in the setup message.
- **Mode: `revealIntersection = false` on both sides.** The server sorts its response
  (`psi_server.cpp`, v2.0.6) so the client cannot map matches back to its own items, and rejects
  a request whose flag disagrees. This is what `psi-cardinality` means in the boundary model.
- **Keys: a fresh client key per session.** Upstream's SECURITY.md: a reused client key lets the
  server see members join or leave the client's set across runs. The PSI key lives exactly as
  long as the passport that authorised the run.
- **Rounds: two `PsiRound` messages.** The client's blinded set; then the server's setup message
  and response together.
- **Set sizes are public** in every candidate (inferable from message lengths). `PsiRound` carries
  no sizes, receipts bucket them (`psi.input_size_self_bucket`), and the storyboard must not claim
  sizes are hidden (section 9). Padding to a declared bucket is possible and implemented by none
  of the libraries.
- **Guard.** The wrapper refuses `max(nClient, nServer) > sqrt(INT64_MAX × fpr)` before calling
  the library, unit-tested at 96,038 / 96,039. With `Raw` this is defence in depth.
- **Errors are opaque.** The WebAssembly binding surfaces every failure as `Error: Assertion
  failed` or an embind `BindingError`; the node records its own context in the `psi.run` receipt
  and never relies on the library's message.
- **Performance, WebAssembly binding.** ~29 s at 10k × 10k, ~291 s at 100k × 100k, linear. The
  storyboard's cohort sizes (hundreds to a few thousand identifiers) take seconds. The setup
  message depends only on the server's set, key and declared client size and is precomputed at
  session start (78 s of the 291 s at 100k; with `Raw` it is valid for any client size). A native
  binding behind a sidecar was **not measured** and is a follow-up, not a blocker for stages 2–3:
  `PsiParty` is the one seam, so swapping the binding touches one package. Until the
  out-of-bounds write above is fixed or guarded upstream, a native build is more dangerous than
  the slow one, not less.

## 6. Decision 5 — Agent passport (ADR-005)

- **SPIFFE ID**: the stable identity `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>` is
  the Cedar principal and the AuthZEN `subject.id`; the per-instance SVID and the passport `sub`
  append `/<instance>`, random per process start, so the instance travels in `subject.properties`
  and in tokens, never in the entity store. The Cedar entity behind that id is **derived** from the
  approved digests at load time and is not written in `entities.json` (SUP-1428, ADR-003's
  amendment), which is what makes "the principal is always an entity the trust already approves"
  true by construction rather than by two files being kept in step. The trust domain is the node's public hostname;
  `digest12` is the first 12 hex characters of the deployment's evidence digest. SVID formats
  follow the SPIFFE X509-SVID and JWT-SVID specifications; the issuer is the node itself, with the
  workload identity key published in `identity.json`. There is no SPIRE: a SPIRE agent cannot
  attest a tenant Pod on this platform and a SPIRE server inside the Pod would be theatre.
  Wording: "SPIFFE identity", never "SPIRE".
- **Task-bound token** (JWT, ES256, holder-of-key): `iss`, `sub` (SPIFFE IDs with instance), `aud`
  (peer SPIFFE ID), `exp` ≤ 15 min, `jti`, `cnf.jkt` (thumbprint of the holder's identity key),
  `task { id, purpose, parentJti, depth }`, `scope { attributeClasses, outputKinds, kMin, kMax,
  roundingWidthMin, notAfter }`, `policy { hash, signer }`, `exchange { hash }`. Delegation uses
  the RFC 8693 shape (`act` claim names the delegating node). `scope.kMin` and `scope.kMax` are
  what `passportKMin` / `passportKMax` carry into the Cedar context, so the floor and the ceiling
  are enforced by policy on both sides and are replayable by `verify`.
- **Scope narrowing** on delegation, checked by the issuer and re-checked by every receiver: sets
  may only lose members, `kMin` may only rise, `kMax` may only fall, `roundingWidthMin` may only
  rise, `exp` may only come earlier, `depth = parent.depth + 1 ≤ 2`. A violation is an issuer bug
  and a receiver Deny.
- **Verification on receipt**: the full chain travels with the message. Each link's signature is
  checked with the issuer's identity key from that issuer's identity document. For an issuer the
  receiver already attested in this session the document is in hand; for a root issuer the
  receiver never talked to — Pharma, seen from a lab — the lab runs the same pinned-channel check
  against Pharma's hostname at verification time. **This is why every lab's pack pins Pharma's
  cloud root and approved digest** (section 1). The last link's `cnf.jkt` must be the key that
  signed the handshake proof; adjacent links must narrow.
- Wording in all material: **compatible with the IETF WIMSE draft**, never "implements WIMSE".
  The draft cited is `draft-ietf-wimse-workload-creds-02` (the Workload Identity Token), with
  `draft-ietf-wimse-http-signature-08`; the two replace `draft-ietf-wimse-s2s-protocol-07`, which
  ADR-005 was written against. Versions as the IETF datatracker listed them on 2026-12-27.

Implemented in SUP-1247 (`packages/passport`, wired in `apps/node`). Six points the
implementation settled, with the reasoning in ADR-005's implementation notes:

- the **caller** presents the chain with its `HandshakeProve` and the responder verifies it, so
  `cnf.jkt` is the presenter's identity key at every link and `child.iss === parent.aud` is what
  makes a chain unforgeable in the middle. An ADMITTED decision carries the identifiers, hashes
  and bounds of the passport it was *admitted under* — never a token;
- the chain is verified **before** the engine: until it has been checked, `context.passportKMin`
  and `context.passportKMax` are a claim the requester made about itself and
  `within-passport-ceiling` would forbid nothing a caller did not want forbidden;
- a root is depth 0, and `passportScope.depth` in a pack is the deepest chain that organization's
  officer accepts from a caller (pharma 0, clinic 1, the labs 2);
- a refused chain is **BLOCKED**, not DECLINED: no boundary declined anything and the engine was
  never asked (ADR-001 item 5, ADR-003 item 4). The stages are `passport.*`;
- `identity.json` publishes `instance` beside the stable `spiffeId`, so a receiver derives the
  SVID a passport names from a document it fetched over a pinned channel;
- **no SVID documents are issued.** Nothing here consumes an X509-SVID or a bare JWT-SVID — the
  channel is the platform's pinned TLS and the identity document already publishes the SPIFFE ID
  with the keys — so the ID scheme and the task-bound token are implemented and the document
  formats are not. This is the one departure from ADR-005 as written.

## 7. Decision 6 — Receipts (ADR-006)

Spans come from the standard `@opentelemetry/sdk-node` tracer with a custom `SpanProcessor`. On
`onEnd` the processor enqueues the span; a signing worker serialises it, canonicalises the object
`{ resource, scope, span }` — the span's OTLP JSON form **together with** its Resource and
InstrumentationScope, because in OTLP JSON those live outside the span and the node-level
attributes are Resource attributes — with JCS, and signs it ES256 with the **receipt key**
generated inside the workload at start and listed in `identity.json`. `onEnd` is synchronous and
WebCrypto signing is not, so `forceFlush()` and `shutdown()` drain the queue, and a session is
not closed until the flush has completed; the last spans of a session, `handshake.outcome` among
them, are never written unsigned. Exporter: OTLP JSON to a file spool in the session directory;
an OTLP/HTTP exporter can be enabled in parallel so a customer's APM sees the same spans.

Span names and the attributes `verify` relies on (all under `cohort.*`):

| Span | Attributes |
|---|---|
| `policy.loaded` | `policy.hash` (meaning hash), `policy.version`, `policy.signer_kid`, `policy.cedar_lang_version` |
| `handshake.peer.tls` | `peer.hostname`, `peer.tls_fingerprint` |
| `handshake.peer.evidence` | `peer.evidence_digest`, `peer.root_fingerprint`, `peer.signer_binding`, `peer.bundle_issued_at`, `peer.evidence_bundle_hash` |
| `handshake.peer.digest` | `peer.expected_digests`, `peer.observed_digest`, `peer.cloud_build`, `decision` |
| `handshake.peer.identity` | `peer.identity_hash`, `peer.identity_key_kid`, `peer.receipt_key_kid` |
| `handshake.policy.evaluate` | `exchange.hash`, `policy.hash`, `entities.hash`, `cedar.decision`, `cedar.diagnostics` (policy ids), `cedar.engine_version`, `side` (`requester`/`responder`), `round` |
| `handshake.outcome` | `outcome` (ADMITTED/DECLINED/BLOCKED/ERROR), `stage`, `reason` |
| `passport.issue` / `passport.verify` | `token.jti`, `token.parent_jti`, `token.scope_hash`, `token.depth`, `narrowing.ok` |
| `psi.run` | `psi.protocol`, `psi.library_version`, `psi.input_size_self_bucket`, `psi.result_hash` (empty on the responder: in cardinality mode it learns no result), `psi.side` (`client`/`server`) |
| `egress.message` | `message.schema`, `message.hash` (empty for a rejection: a refused message is not stored), `egress.k`, `egress.width`, `egress.suppressed`, `budget.remaining`, `egress.decision`, `egress.rule`, `egress.reason` |
| `agent.plan` | `agent.plan_source` (`model`/`fallback`), `agent.plan_hash`, `agent.criteria_hash`, `agent.probe_classes` |
| `agent.tool.call` | `agent.tool`, `agent.tool_arguments_hash`, `agent.tool_result_hash` |
| `agent.model.call` | `model.endpoint_host`, `model.evidence_digest`, `model.signer_binding`, `model.name`, `prompt.hash`, `completion.hash` (no text) |
| `agent.conclusion` | `agent.dataset_id`, `agent.decision`, `agent.notes_considered`, `agent.notes_read`, `agent.notes_refused`, `agent.truncated`, `agent.matching_count_band` (`below-k`/`at-or-above-k`), `agent.passport_k_min`, `agent.missing_attribute_classes`, `agent.assessment_hash` |

The four `agent.*` spans are the local agent's steps (SUP-1248) and are written by the agent
itself, not by the client that reached a tool or an endpoint: reading a note and asking for a
completion are steps of a run, so the run accounts for them whatever transport served them.
`agent.conclusion` carries neither the cohort count nor a bucket of it, only whether the count
cleared the floor this organization's policy set delegates. A bucket would need the width the
handshake admitted, which the responder's node does not have at that point in the run (it arrives
with the passport, SUP-1247), and a grid of the node's own choosing could be finer than the
bucket that actually crossed — so the span would disclose more than the message beside it. The
bundle is publishable by construction, and an exact cohort count is the one number in a Clinic
session that must not be in it.

Resource attributes on every span: `cohort.session_id`, `cohort.node.spiffe_id` (with instance),
`cohort.node.evidence_digest`, `cohort.node.cloud_build`, `cohort.node.evidence_host` (the
hostname the node's evidence and `identity.json` are served on, so a receipt names the binding of
section 1.2 without a reader having to derive it from the trust domain).

Binding each span to the issuing node's Deployment Evidence is the chain in 1.2: span → receipt
key → `identity.json` → served on the evidence host → bound by the peer's observation span
`handshake.peer.identity`, which that peer signed with its own receipt key. In a two-party
session each party vouches for the other's key binding; `verify` makes the cycle explicit.

### 7.1 Bundle layout

```
receipts/<session-id>/
  manifest.json                     # session id, participants, started/ended, sha256 of every file below
  spans/<node>.otlp.json            # standard OTLP ExportTraceServiceRequest JSON
  signatures/<node>.jsonl           # {spanId, jws} per span; payload = JCS({resource, scope, span})
  identity/<node>.json              # identity.json, as that node publishes it about itself
  identity/observed/<node>-<hash>.json # identity.json as another node saw it served, by its digest
  evidence/<node>.bundle.json       # /.well-known/swarm-evidence as the node that called it fetched it
  evidence/<node>.tls-leaf.pem      # the TLS leaf that channel was pinned to
  evidence/observed/<node>-<bundleHash12>.{bundle.json,tls-leaf.pem}  # the same, as a responder fetched it for a caller
  trust/<cloud>.root.pem            # pinned roots
  trust/<cloud>.root-quote.json     # pin-time quote verdict and the collateral used
  trust/<org>.approved-digests.json # the approved-digest list from the pack, officer-signed
  policies/<org>/…                  # policy set + policy-set.sig
  requests/<exchangeHash>.json      # the canonical AuthZEN request: pre-send, counter-proposal and RunPsi evaluations
  entities/<org>/<exchangeHash>.json# the entity set that organization evaluated with
  handshake/<peer>.prove.jws        # every HandshakeProve
  messages/<hash>.json              # every A2A message that crossed a boundary
  tokens/<jti>.jwt                  # every passport
```

Each node writes its own part; the recording host merges them by session id. `verify <dir>`
(ADR-006 has the exact steps) re-checks every evidence bundle against the pinned roots offline,
re-verifies the roots' embedded quotes from the cached collateral, re-verifies every span
signature, replays Cedar for every `handshake.policy.evaluate` span from the stored request and
entity set, walks the passport chain against the stored handshake proofs, re-hashes messages
against `egress.message` spans and prints the storyboard's lines. It runs in about a second with
collateral cached (Cedar replay is milliseconds; the root quote check is what needs collateral).
Anything it cannot prove it prints, never as silence — and it prints the two kinds apart, because
they are different accusations:

- **`not proven`** (`!`) is a clause no bundle could carry: the root quotes' TCB status, the
  revocation lists, Super Protocol's measurement registry and Microsoft Azure Attestation, which
  `--collateral` turns on (SUP-1268), and the Confidential Router's signer binding, which is the one
  waiver the design grants and prints (ADR-001 item 6). It does not move the verdict.
- **`missing`** (`×`) is a part the bundle had to bring and did not: a participant with no spans
  file, an organization with no signed trust section, an `identity.json` or a signatures file that
  is not there, an evidence bundle or TLS leaf for a node that took part in an **admitted** session,
  a policy set or an archived request or entity set for a `handshake.policy.evaluate` span, or the
  document behind any receipt that names one. It makes the verdict **INCOMPLETE** (exit 3) — not
  VERIFIED, because the evidence for the surrounding claims was left out, and not FAILED, because
  nothing here was refuted. A node refused at the digest step, Lab C in the storyboard, is without
  archived evidence by the rule and not by an exception for its name.

The verdicts are **VERIFIED** (exit 0), **INCOMPLETE** (3) and **FAILED** (1); exit 2 is a command
that could not run, which is never a statement about a bundle.

The officer signature over a trust section is not an anchor on its own — the officer's public key
travels with the thing it signs — so `verify` takes `--trust <dir>`, a directory of published
`<organization>/pack.json`, defaulting to this repository's `policies/` and carried in the `verify`
image. Every organization's officer key id and JWK must be the published ones and every root its
trust section pins must be published for the same cloud; the session window is taken from the
signed span timestamps, and the manifest's declared window has to contain them.

Four names in that layout are more specific than the sketch above, each for a reason a merge
found (SUP-1250):

- `requests/<hash>.json` and `entities/<org>/<hash>.json` use the **hex** spelling of the exchange
  hash. The canonical framing is `sha256/<base64url>`, which carries a `/`, and a file name cannot.
- `trust/<cloud>-<fingerprint12>.root.pem` carries the root's fingerprint as well as its cloud,
  because a pack may pin several roots for one cloud — it has to, during a root rotation — and two
  parts of one merged bundle that both wrote `trust/<cloud>.root.pem` with different certificates
  would be a merge with no answer. `verify` reads the name as opaque and takes the cloud from the
  officer-signed entry that pins the fingerprint.
- `handshake/<peer>-<jws12>.prove.jws` likewise, because one peer proves itself once per round and
  a counter-proposal is a second round.
- `trust/<org>.approved-digests.json` is the pack's whole **signed trust section**, officer key
  included, and not a bare list: `verify` loads it through `TrustStore.load`, the loader a node
  refuses to start without, so the bundle is held to the deployment's own standard — signature,
  root fingerprints and pin-time quote verdicts included.

Every JSON file a node writes into the bundle is in its RFC 8785 canonical form, because several
parts of one merged bundle may carry the same document: a request is archived by both sides of a
handshake, and an identity document by its own node and by every peer that fetched it. Two writers
that agreed on the document and not on its key order would be a merge conflict over nothing.

One recorded session is one session id. `sessionId` in the chart's values is set once for the whole
recording; without it each deployment uses `s-<organization>`, which is right for a single-node
stand and unmergeable for a recording.

### 7.1a How the bundle leaves the Pod

On a real deployment the receipt store is an `emptyDir` and a published cluster space's tenant
credential grants `pods/log` and nothing that reads a file, so `verify` has no input at all unless
each node publishes its own part. ADR-006's consequence line already settles that this is
publishable — the bundle carries hashes, ranges and public documents, and the one number a Clinic
session must not publish is not in a receipt by construction (decision 4). So (CTO decision on
SUP-1269):

- the gate serves the bundle unauthenticated under
  `/.well-known/cohort-agent/receipts/<session-id>/`, read-only, excluded from any auth proxy like
  the other `/.well-known/` paths, relaying `node`'s bytes unchanged — the node is the only
  component that holds the receipt key, and a gate that re-serialised a file would be a gate that
  could change one;
- `node` serves it on localhost at `/internal/receipts/`, and serves only a path its own manifest
  names, regenerated from the append-only journal on each read;
- `verify --from <hostnames>` fetches each part, checks every file against the hash in the manifest
  it travelled with, and merges them, so the QR-code promise is "point at the five hostnames";
- there is no declared storage **for the bundle's sake**. A dependency and a credential for no claim
  the video makes.

Since ADR-010 §3.1 the store is nonetheless on a `PersistentVolumeClaim` — at
`/var/lib/cohort/state/receipts`, beside the applied generations and the published ledger — and for
a different reason than durability of the bundle: a node that can apply a boundary change writes a
`boundary.applied` receipt, and a change receipt that did not survive the restart after it would be
a receipt of nothing. What the claim survives is a Pod restart, a reschedule inside the confidential
VM and `unpublish → reconfigure → publish`; what it does not survive is a listing version move or a
boot of the VM, whose state disk the platform wipes. The transport above is unchanged, and so is the
reason it is not load-bearing.

Nothing about that transport is load-bearing. Every file is covered by a manifest, every span by a
signature, and `verify` re-checks both — a host that serves a tampered part produces a bundle that
fails step 1, which is what step 1 is for.

### 7.2 What a node says about its own session

The demo dashboard renders live node state, so a node publishes two documents (ADR-009, SUP-1249),
both projected from the receipts above and from the signed pack:

| Document | Served at | Carries |
|---|---|---|
| `PublicNodeStatus` | `GET /public/status` on the gate, unauthenticated | identity from the pack, the boundary from the signed policy set with each rule's `@summary` line, the verdicts this side reached about other nodes (the node's outbound half merged with the gate's inbound half), handshake outcomes, and the schema and hash of every typed message that crossed |
| `NodeSessionState` | `GET /internal/session` on the node, localhost only | the public document plus the inside of the perimeter: counts, the model calls, and the agent's own conclusion |

The split is the boundary applied to the screen: what an organization is willing to say about
itself in public is enough to draw its card, and nothing derived from a record leaves the Pod. The
dashboard container reads its own node and its own gate over localhost, the other organizations
over their public status pages, and composes one board from them — every attestation claim on it
is some *other* node's verification of the node it describes.

## 8. Decision 7 — Repository, CI, images, SBOM, listing (ADR-007)

```
apps/
  node/            NestJS: handshake, boundary, egress, passport, receipts, local agent, PSI party, session budget
  gate/            NestJS: inbound gate, identity.json, Agent Card, forwarder
  records-mcp/     MCP server over synthetic notes
  dashboard/       Next.js demo UI (stage 3)
  verify/          plain Node CLI
packages/
  peer-attestation/  pinned channel (undici) + verifyHostname wrapper + pack-sourced trust + pin-root
  boundary/          Cedar schema, AuthZEN mapping table, pre-checks, intersection, meaning hash
  egress/            schemas enforcement, rounding, k-threshold
  passport/          SPIFFE IDs, SVIDs, task tokens, narrowing
  receipts/          span processor, signer, bundle writer/reader
  psi/               binding to the chosen library
  schemas/           JSON Schemas (A2A, identity.json, policy-set, approved-digests, bundle manifest)
policies/            pharma/, clinic/, lab-a/, lab-b/ example packs (unsigned templates + signed demo copies)
data/synthetic/      notes and candidate tables, every file headed "SYNTHETIC DATA"
listing/
  app.yaml           the marketplace listing (mirrored to swarm-marketplace-catalog by PR)
  chart/             Helm chart `cohort-agent`
  tests/             helm lint, golden renders and the one-digest-per-version invariants
  versions/labc/     the Lab C listing version — stand only, never the public catalog
docs/architecture.md, docs/adr/
.github/workflows/
  ci.yml             lint, typecheck, unit tests, schema tests, policy tests, verify over a fixture bundle
  image.yml          buildx per app → ghcr.io/super-protocol/cohort-agent/<app>; SBOM (syft, SPDX) attached with oras; digests in the job summary
  listing-check.yml  listing/tests/run.sh, plus the catalog's apps/tests against listing/app.yaml
```

Images: one multi-stage Dockerfile per app, base images pinned by digest, `pnpm fetch` from the
lockfile in its own stage, the build stage with `--network=none`, so the only network at build
time is the npm registry and the base-image registry. `linux/amd64` only, with buildx
`provenance` and `sbom` set explicitly so the pushed object is a single image manifest and the
digest the job prints is the digest the listing declares and the cloud resolves. The SBOM is
generated with `syft` (SPDX JSON) and attached with `oras attach --artifact-type
application/spdx+json`; the job checks `oras discover` finds it, and uploads it as a release asset
too. Tags `v<semver>` build and publish; `main` builds and publishes `:main-<sha>` for the stand.
GHCR packages pushed from a private repository are private and the listing has no pull-secret
parameter: the packages are made public together with the repository (SUP-1260), and until then
stand deployments use a temporary pull secret outside the listing. The SBOM lists Cedar, the PSI
library, the OTel SDK and `jose` with exact versions: that is the answer to "is this really Cedar?".

Listing (`swarm.cloud/v1alpha1 AppDefinition`): one component `cohort-agent` from the chart,
images declared by digest, parameters `hostname` (widget `hostname`; chosen explicitly at deploy
time, never generated, and frozen for the recording window, because the packs name peer hostnames
and a rename changes the trust domain) and `organizationPack` (sensitive, textarea: the signed
pack JSON, which carries the Router key in `credentials`). The chart serves
`/.well-known/cohort-agent/` and the
Agent Card unauthenticated and excludes them from any auth proxy. The hostname-derived fields are
excluded from evidence exactly as `apps/confidential-router/app.yaml` does (`/spec/rules/0/host`
on the Ingress and the public ConfigMap `data`); nothing else varies between deployments outside
Secrets. `evidence.expectedDigest` is read from two real deployments, never from the render
(marketplace skill, trap 7); with two clouds on the same API build it is one value.

The Lab C version: branch `demo/lab-c-patch` off the release tag with one line changed in
`packages/egress/src/rules/k-threshold.ts`, tag `v0.1.0-labc.1`, images and SBOM built by the same
workflow, `listing/versions/labc/app.yaml` naming those digests with the title suffix "[demo:
egress threshold disabled]". It is seeded to the recording stand's private marketplace as a
one-app slice and is **not** merged to the public catalog. Seeding makes it the listing's
current version (`app-publishing.service.ts:200`; new deployments render it,
`deployments.service.ts:681`), so the order is fixed: deploy Pharma, Clinic, Lab A and Lab B;
seed the Lab C version; deploy Lab C; check `current_version_id` before any later deployment;
re-creating an honest node afterwards requires republishing the honest version first.

## 9. Decision 8 — Threat model of the storyboard (ADR-008)

| Scene | Proves | Does not prove |
|---|---|---|
| Header digests | Both nodes attest to the approved listing version's digest for their cloud build, bound to their TLS leaves, chaining to roots pinned by signed policy | That the listing's images were built from this repository (reproducible builds are a goal, SBOM is evidence, not proof) |
| **ADMITTED** (Lab A) | Lab A's hostname serves fresh evidence, hardware-bound signer, root pinned by Clinic's officer, digest approved, identity key bound by publication; Lab A proved possession of that key; Cedar on both sides permitted the canonical request; passport narrowed | That Lab A's dataset is real (it is synthetic and says so); that nobody with cluster-scoped RBAC in Lab A's cloud could enter the Pod (platform caveat); that the root's TEE quote is current (verified at pin time with the collateral cached then) |
| **DECLINED** (Lab B) | Everything ADMITTED proves about attestation, plus: the real Cedar engine on Lab B's side returned no matching permit for the proposal, and Clinic's engine forbade the counter-proposal through the passport-ceiling policy; the policy ids in the diagnostics are from the signed sets | That Lab B's policy is "stricter" in general — only that it had no intersection with this request |
| **BLOCKED** (Lab C) | Lab C's hostname serves valid, fresh, hardware-bound evidence whose digest is **not** an approved one; the exchange request body was never evaluated and no A2A task message was sent; the diff between listing versions is one line | That the patched code is malicious; that Lab C could not talk to anyone else (nothing here restricts Lab C's own egress); that "0 bytes" includes the handshake metadata, which did cross |
| Model call | The Confidential Router endpoint served fresh evidence chaining to a pinned root with an approved digest over a pinned channel | That the Router's evidence signer is hardware-bound: it is not today, and `verify` says so |
| Single result | One `CohortResult` reveals no more than a range above `k` | That a sequence of results across sessions reveals no more: composition is bounded by the session budget, not by the egress function |
| **verify** | Offline: every bundle, span signature, Cedar decision, passport narrowing, message hash and PSI result hash re-checked against pinned roots and the roots' quotes from cached collateral | Collusion of all parties in a session (each party's key binding is attested by the other's observation); anything about data that never left a perimeter |

Residual risks and their owners are in ADR-008.

## 10. Stage plan hooks

| Stage | This document's inputs |
|---|---|
| 2 — core | ADR-001, 002, 003, 004, 006; `packages/peer-attestation`, `boundary`, `egress`, `receipts`; `apps/gate`, `apps/node` with the handshake and the outcomes; SUP-1259 and SUP-1260 run in parallel; the hardware-bound signer requirement is a **stand** requirement (SUP-1258), not a code switch |
| 3 — PSI, passport, local agent, dashboard | ADR-005 (`packages/passport`, done in SUP-1247), section 5.4 (SUP-1239 result, done in SUP-1246), `records-mcp` and the local agent (done in SUP-1248, `docs/local-agent.md`), Confidential Router as a model dependency; SUP-1258 clouds ready |
| 4 — verify, listing, deployments, recording | ADR-007, SUP-1251, two deployments to read the digest, Lab C version on the stand in the fixed order |

## 11. Open questions

| # | Question | Owner | Needed by | State |
|---|---|---|---|---|
| Q1 | Recording clouds at the hardware-bound signer floor | DevOps (SUP-1258) | stage 4 start | Decided: leave azure-test, build two fresh clouds from `build-523-release` with the API ≥ `6d36444` on the same build; ~$80/day, $200–300 for the window; the spend is Denis's decision, posted on SUP-1258. Verify `hardwareBound: true` on the control plane and on one tenant hostname before deploying. `tdx-azure` has not been seen live yet. |
| Q2 | Publish the verifier library | DevOps (SUP-1259) | end of stage 2 | Done: `@super-protocol/swarm-attestation@0.1.0` on npm, 2026-12-28, Apache-2.0, built from swarm-cloud `develop` `6144abe9`; the first publish was manual and from here on a `swarm-attestation-v<version>` tag publishes through OIDC trusted publishing. This repository consumes it from npm and keeps no copy of the verifier (SUP-1271). |
| Q3 | License: application, verifier library, and the two attestation packages | Denis (SUP-1260) | before the repository goes public | Decided 2026-12-27: application Apache-2.0 (LICENSE added); verifier library Apache-2.0 as `@super-protocol/swarm-attestation`; the attestation packages are BUSL-1.1 (mislabelled `BSL-1.0`, SUP-1263) and stay confined to `pin-root` and `verify`. Repository name stays `cohort-agent`; GHCR packages go public with the repository at stage 4. |
| Q4 | Node port of the Chrome extension's `verifyRootCertificate` (its WASM loader uses `chrome.runtime.getURL`) | Developer, stage 2 | stage 2 | Answered 2026-12-27 (SUP-1242): there is nothing to port but the loader. `@super-protocol/attestation-wasm` ships a Node entry point (`/node`, also the `node` export condition) whose host reads `wasm_exec.js`, `tdx_verifier.wasm`, `sev_snp_verifier.js` and `sev_snp_verifier_bg.wasm` from the package directory with `node:fs` and `pathToFileURL`; the four `chrome.runtime.getURL(...)` options are simply dropped. Measured on Node 22.23.2: verifier ready in 209 ms; the real `CN=Super Swarm Root CA` of `release.swarm.superprotocol.dev` verifies `quoteIntegrity: true` with its report data bound to the root's public key in 53 ms **offline**, and `{quoteIntegrity, certChainRevocationStatusOk, tdxTcbStatus: UpToDate, qeTcbStatus: UpToDate}` in 1.8 s with collateral. Implemented as `cohort-agent policy pin-root` in `apps/verify`, tested against that root as a committed fixture. Two corrections below. |
| Q5 | Lab C listing version on the stand | QA/Developer (SUP-1251) | stage 4 | Answered from code: one-app slice seeding works, prerelease semver accepted, adoption never offers it as an upgrade; the `currentVersionId` trap is handled by the deploy order in section 8. To be tried on the stand in SUP-1251. |
| Q6 | Header digests: one value per (cloud build, listing version); with both clouds on the same build the two header values are equal by design | Design Engineer, Videographer (via CEO) | stage 3 | Open: the storyboard and visual language to reflect it. |
| Q7 | Voice-over wording: "SPIFFE identity" with no SPIRE; "compatible with the IETF WIMSE draft"; "verified confidential endpoint" for the model, not "attested like the labs"; "zero bytes of data" for Lab C | CEO | stage 5 | Open. |
| Q8 | PSI library, measured | Developer (SUP-1239) | stage 3 | Answered 2026-12-27 (`spikes/psi/FINDINGS.md`, merged `f5ecdd5`): `@openmined/psi.js` 2.0.6, `DataStructure::Raw`, cardinality mode, fresh client key per session — section 5.4. Left open, not blocking: speed and build reproducibility of a native binding, needed only if a live 100k × 100k run is ever wanted. Two upstream defect reports are pending Denis's go-ahead (outbound action). |
| Q9 | Cedar WASM expressiveness, determinism and policy-set hash stability | Developer (SUP-1240) | stage 2 | Answered yes on all three; the meaning hash in 4.5 is the spike's. |
| Q10 | Confidential Router endpoint, model, keys | DevOps (SUP-1241) | stage 3 | Answered: `https://api.router.superprotocol.com/v1`, `qwen/qwen3-coder-next`, five keys minted by a human, key in the pack only, hardware-bound check waived for this endpoint (5.3). SUP-1248 added two things the implementation needed: the endpoint serves no `identity.json`, so `verifyModelEndpoint` answers with a `VerifiedEndpoint` and stops at the platform's evidence (5.3); and the sampling settings are part of the signed `trust.model` section, because the determinism claim is about them (`docs/local-agent.md` section 5). SUP-1296 moved the key one level out, to the pack's unsigned `credentials` sibling: still the pack and nowhere else, but no longer inside the section the node archives into its published receipt bundle. |
| Q11 | Hostnames and trust domains | CTO, DevOps | stage 4 | Answered: marketplace-managed `conf-apps.superprotocol.dev`, no zone conflict; hostnames chosen explicitly and frozen for the recording window (SUP-1258 carries it). |
| Q12 | Platform `quoteVerifier` injection in `verifyHostname`; node-local attestation API | CTO | — | Roadmap, not blocking. The `quoteVerifier` issue is filed in the swarm-cloud tracker by the CTO. |
| Q13 | Session budget parameters (results per passport chain, per day) | CTO with Developer, stage 2 | stage 2 | Settled 2026-12-27 (SUP-1244, PR #6): 3 `CohortResult` messages per passport chain and 10 per requester and dataset per day, the defaults ADR-004 decision 7 proposed. The counters live in `apps/node`; the gateway refuses when the budget is spent and records it in the `egress.message` receipt (`budget.remaining`). |
| Q14 | The policy vocabulary (purposes, criterion ids, criterion values) is not in the signed policy set | Developer, raised by SUP-1248 | before stage 4 | Open. Section 5.1 says every enum is drawn from the policy set's vocabulary and `packages/egress` takes one, but the Cedar schema types `purpose` as `String` and has no place for criterion ids or values, so there is nothing in `policies/<org>/` to read them from. Today they are a committed constant in `apps/node/src/agent/vocabulary.ts` — in the image, covered by the digest, not settable by a Secret — and the attribute classes already come from the signed entity set. Fix: a `vocabulary.json` in the policy-set manifest, under the officer's signature, with the meaning hash recomputed. |
| Q15 | An exchange hash has two spellings on the two halves of the protocol | Developer, raised by SUP-1248 | — | Answered 2026-12-27 (CTO): **not** unified in stage 3. The handshake documents write `sha256/<base64url>` (ADR-001) and the A2A messages write 64 hex (`a2a/common.schema.json`); they are the same 32 bytes in two framings, the crossing is `hexDigest` and `admittedSessionOf` is the one place a node does it (SUP-1247). Unifying the two would touch published schemas and the handshake proof they are compared inside, for no gain the recording needs. |
| Q16 | Keycloak's evidence on the recording clouds: digest per cloud build, hardware-bound signer or not, JWKS and issuer URLs for the five realms | DevOps (SUP-1378) | SUP-1379 start | Open (ADR-010). |
| Q17 | Realm backup and restore, and whether a restore keeps the realm's signing keys | DevOps (SUP-1378) | stage 3 of SUP-1375 | Preliminary (DevOps, 2026-12-31): keys live in the realm database; dump-and-restore keeps them, a partial export does not. To be tested on the stand. |
| Q18 | Storage classes on the recording clouds, what backs them, whether 1 Gi binds, and that a bound claim does not move the snapshot | DevOps with Developer (SUP-1384) | SUP-1384 | Partly answered (ADR-010): local-path-provisioner on the VM state disk, wiped on VM boot; binding and snapshot to be measured with `0.2.0`. |
| Q22 | NeMo Guardrails: library version to pin, sidecar image and resource floor, the loopback LLM relay | Developer, new stage-2 issue | stage 2 of SUP-1375 | Open (ADR-010 §8). |
| Q23 | Handshake protocol bump binding `requesterSessionId` into the proof JWS once all five run `0.2.0` | CTO with Developer | stage 3 of SUP-1375 | Open (ADR-010 §5.1). |
| Q19 | Slots-to-Cedar compiler: the five committed shapes round-trip; a hand-written set outside them is shown read-only, never rewritten | Developer (SUP-1380), Design Engineer (SUP-1377) | SUP-1380 start | Open (ADR-010). |
| Q20 | Four-eyes approval as a signed setting | CTO | after SUP-1383 | Deferred (ADR-010). |
| Q21 | Platform sealing for the state key (node-local attestation API), retiring the deployer residual of ADR-010 §6 | CTO, platform roadmap | — | Roadmap. |

Nothing in this list is implicit: a question without an owner does not exist here.

Two facts this document stated and SUP-1242 corrected while answering Q4:

- The attestation packages are pinned at **0.3.0** (`attestation-wasm`) and **0.3.1**
  (`attestation-common`), which is what the Chrome extension depends on, not the 0.1.1 named in
  ADR-002 at design time. 0.1.1 has no SEV-SNP glue files and no `sevGlueUrl` / `sevWasmUrl` /
  Azure MAA options at all, so the extension's own checks cannot run against it.
- `pin-root` cannot yet cache Intel's collateral into the pack. `verifyTeeEvidence` fetches it
  inside the WASM module with `getCollateral: true` and does not hand the bytes back
  (`attestation-wasm` 0.3.0), so the pack records the verdict and a hash of it, and `verify`
  re-running the full TCB check still needs the network. The quote's integrity and its binding to
  the root's key do re-verify offline, which is most of what the last scene claims. Closing the
  gap needs an upstream change in `Super-Protocol/sp-nodejs-addons`; it is a follow-up for
  ADR-006 decision 6 step 2, not a blocker for stage 2.

## 12. Decision 10 — Operator console (ADR-010)

Added 2026-12-31 (SUP-1376, stage 1 of SUP-1375). Denis's ruling on the live stand: the console
must become a real operator product with login, not a screen that records proposals.
[ADR-010](adr/ADR-010-operator-console.md) carries the decisions, the alternatives and the
contract for the build issues; this section is the summary.

| Question | Decision |
|---|---|
| Who may act | OIDC, Authorization Code with PKCE, the dashboard server as a confidential client; the browser never holds a token. The **node** validates every token (issuer, audience, JWKS signature, expiry) and maps one claim to `officer` / `operator` / `viewer`. Keycloak is deployed alongside each organization with Deployment Evidence of its own (SUP-1378); any OIDC provider works. |
| Where the provider is named | In the pack's signed `trust.identityProvider`, because who may authorize a boundary change is a trust decision like a pinned root. The client secret and the state key go to the unsigned `credentials` sibling. **The listing gains no parameter.** |
| Who signs an applied set | A fourth key, the **organization signing key**, generated inside the `node` process and published in `identity.json` beside the identity and receipt keys, bound to evidence by a peer's observation exactly as they are. It signs only on a request the node has authenticated to a role. The officer key stays the anchor: it signs the pack, which is generation 0, and a re-signed pack re-anchors the node. |
| What the receipt says | `boundary.applied` (and `peers.applied`, `settings.applied`, `session.started`, `key.rotated`, …): previous and new meaning hash, signer kid, role, opaque subject hash, token hash and `jti`, issuer and JWKS kid, provider evidence digest. No names. `verify` walks the chain from the officer-signed origin and prints "identity attested by the identity provider, not by hardware". |
| Where state lives | A `PersistentVolumeClaim` in the Pod spec (same name everywhere, so the digest moves once per listing version), every file sealed with AES-256-GCM under a key from the Secret; the receipt store moves onto it with retention. Generations are append-only; rollback is a new generation. The claim survives a Pod restart and `unpublish → reconfigure → publish`, **not** a listing version move (a new deployment) or a boot of the confidential VM (the platform wipes the state disk): the officer's export, anchored on the pack's officer key and importable into a new deployment of the same pack, is the durability across those. The organization-level receipts are published as a **ledger** at `/.well-known/cohort-agent/ledger/`. |
| How peers see a change | At their next handshake: the meaning hash already travels in `HandshakeHello` and in every evaluation span. Apply **closes** agreements made under the old set or with a revoked peer; the next request re-handshakes and gets a normal outcome. No new outcome. The gate reads applied trust from the node over loopback and fails closed to the pack's list. |
| Sessions | Started from the console with parameters, signed and recorded; the requester mints `s-<ulid>` and it travels in `HandshakeHello.requesterSessionId` so `verify --from` still merges by one id (newest session by default, `--session <id>` otherwise). |
| What a node without a provider does | Exactly what `main` does today: proposals, officer-signed sets, no login on the board hostname. The recording stand stays valid while stage 2 is built. |
| NeMo Guardrails | A Python sidecar in the node Pod running rails only; the model call stays in the node over the pinned channel through a loopback relay. The rails configuration ships in the pack, its hash in the signed `trust.model.guardrails`; `agent.model.call` records the hash and the rails that fired. |
| Standards facts | `GET /internal/console/facts`: one typed row per standard (MCP, A2A, SPIFFE, OAuth 2.1, Cedar, NeMo Guardrails, IETF RATS, OpenTelemetry) with versions read from the installed packages and identifiers from the node's own documents; the UI hard-codes none of it. |

The threat-model deltas (compromised provider, stolen token, replay, role escalation, Keycloak
alongside, host operator on the volume, deployer holding Secret and volume) and the sentences the
UI may and may not use are in ADR-010 §6 and §2.6. Migration of the five organizations is §7:
listing `0.2.0` measured first, packs re-signed with `trust.identityProvider`,
`credentials.stateKey` and **both** digests approved for the window, Keycloak first, then
**delete and create** on the same hostnames (a reconfigure cannot move a deployment to a new
version), and a second re-signing that drops `0.1.8` afterwards.
