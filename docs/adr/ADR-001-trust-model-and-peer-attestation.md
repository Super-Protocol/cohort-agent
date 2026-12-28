# ADR-001: Trust model and peer attestation in both directions

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

Before a node sends anything to a peer it must know the peer is the approved application running
in a genuine confidential cloud, and before a node serves anything it must know the same about the
caller. The platform publishes signed Deployment Evidence at `/.well-known/swarm-evidence` and
ships a verifier — `@swarm-cloud/swarm-attestation` inside the monorepo when this decision was
taken, published on npm as `@super-protocol/swarm-attestation` since 2026-12-28 (SUP-1259) and
consumed from there (SUP-1271). The marketplace gatekeeper
(`apps/marketplace-gatekeeper`) is the existing consumer of that verifier and the closest thing to
a reference.

Facts that shaped the decision (swarm-cloud `develop` `6a10571e`, live checks 2026-12-27):

- `verifyHostname` (`libs/swarm-attestation/src/verify.ts:22-84`) does chain, root match, JWS,
  freshness, channel binding and signer binding. It takes a `fetcher` (`:86-121`).
- `evidence.service.ts:66-120` captures the TLS fingerprint on one socket (`:143-160`) and lets
  `verifyHostname` fetch the bundle on another. Between those two connections, and between the
  check and the data request that follows, the server behind the hostname can change.
- `gate-reconciler.service.ts:291-297` pins a cloud root on first sight. For peer clouds that is
  trust-on-first-use.
- The verifier does not verify the root's TEE quote; the live bundles carry
  `rootCaTeeQuote: {"status":"not-implemented"}` and the quote actually lives in the root
  certificate's `0.6.9.42.840.113741.1337.6` extension. The Chrome extension verifies it with
  `@super-protocol/attestation-wasm` (`apps/swarm-chrome-extension/src/utils/root-tee-evidence.ts:354`).
- `requireHardwareBoundSigner: true` is satisfiable only on clouds at the SUP-636/SUP-922 floor.
  Measured: `false` on `azure-test`, `analyst-stand.conf-apps`, `azure-prod`, `api.router`;
  `true` on `qwen-92c2c889` (SEV-SNP, chain length 3).
- Inbound TLS terminates at the cloud gateway; the application sees plain HTTP.
- The node-local attestation API (`/v1/attestation/request`) is a documented contract with no
  implementation in `apps/swarm-node/src`.

## Decision

1. **Outbound** — a `PinnedChannel` per peer: one undici `Agent` (a `Dispatcher`) whose
   `connect.checkServerIdentity` records the leaf fingerprint on the first connection and rejects
   any later connection with a different leaf. A `fetch` wrapper passes it as `init.dispatcher`;
   that wrapper is the verifier's `fetcher` and the A2A client's `fetchImpl` (`@a2a-js/sdk` 1.3.0),
   so the evidence fetch and every A2A request share the pin. A `node:https` agent cannot do this:
   Node's global `fetch` takes a dispatcher, not an agent. Agent Cards advertise JSON-RPC over
   HTTPS only, because a gRPC transport would bypass `fetchImpl`. The evidence fetch runs with
   `observedTlsFingerprint` = the pinned fingerprint, `trustedRoots` = the roots for that peer's
   cloud from the organization pack, `maxBundleAge` = 5 minutes, `requireHardwareBoundSigner:
   true`. Then `hexDigest(payload.evidenceDigest)` must be one of the pack's approved digests for
   that peer, keyed by the peer cloud's API build (one digest per (cloud build, listing
   version)). Then `/.well-known/cohort-agent/identity.json` is fetched over the same dispatcher
   and must be signed by the receipt key it lists and name the same hostname and digest. All A2A
   traffic for the session uses the same dispatcher. A pin failure discards it and restarts the
   handshake. Verdicts are cached 30 seconds keyed by `host::digest`. Producers republish every
   60 s (`ingress-sync-worker.config.ts:6`), so `maxBundleAge` 5 minutes has headroom.
2. **Inbound** — the `gate` container is the Ingress target and `node` listens on localhost. A
   caller sends `HandshakeHello` naming its evidence host and identity key id; the gate runs the
   outbound check against the caller's host and requires `identity.json` there to list that key;
   the caller then signs a gate nonce bound to both hostnames and the exchange request hash with
   that key. Only after both checks does the exchange request reach `node`. The identity path
   and the Agent Card are served unauthenticated and excluded from any auth proxy in the chart
   (on `analyst-stand` that path hits the oauth2 proxy's 302 today, which would read as an
   attestation failure). The `HandshakeProve` JWS is stored in the session bundle.
3. **Key binding** — the client identity key and the receipt key are generated inside the
   workload at start (WebCrypto, non-extractable) and published in `identity.json`, served by the
   node's own gate on the hostname whose TLS leaf is in its Deployment Evidence. They are
   generated in the **`node`** container, which signs with them; the gate fetches the signed
   document on localhost and publishes it unchanged, holding no key material (SUP-1242 review). The binding is
   "served by the attested deployment", observed by the peer over a pinned channel, and recorded
   in the peer's signed receipt. When the node-local attestation API ships, `identity.json` gains a
   `NodeRequestEnvelope` over the client key and the binding becomes quote-level; this is the
   upgrade path, not a prerequisite.
4. **Root pinning** — roots and approved digests enter a node only in the signed organization
   pack. `cohort-agent policy pin-root` verifies the root certificate's embedded TEE quote and
   network-type extension (the Chrome extension's checks) before writing the root into the pack
   for the officer to sign. No runtime path adds a root. Trust-on-first-use is not implemented.
5. **Outcomes** — BLOCKED when any attestation step fails on either side (no exchange request body
   evaluated, no task message sent); DECLINED when both attested and Cedar denies after at most one
   counter-proposal; ADMITTED otherwise, with a passport scoped to the admitted request; ERROR
   when a pre-check or the engine fails (ADR-003), which is never rendered as a decision.
6. **The Confidential Router is not a peer.** It gets the pinned channel, pinned root, approved
   digest and freshness checks, but `requireHardwareBoundSigner` is waived for the model endpoint
   only, the observed `signerBinding` is recorded, and `verify` prints it (ADR-004).

## Alternatives considered

- **Reuse the marketplace gatekeeper's two-socket check.** Rejected: the time-of-check/time-of-use
  gap between the fingerprint socket, the fetch and the data connection is exactly what the issue
  asks us to close.
- **mTLS with the deployment's own certificate as client identity.** Not possible: the TLS key is
  in the cloud gateway inside the TEE, never in the tenant Pod.
- **Client key bound through `verifyWorkloadEvidence`.** The right end state, but the producing
  API is not implemented and statements are minted only at lock time. Recorded as the upgrade path.
- **Fingerprint inside the evidence bundle.** Impossible for an application: the bundle is the
  platform's snapshot taken at lock; a runtime key cannot enter it.
- **Trust-on-first-use for peer cloud roots**, as the marketplace does. Rejected: the video's claim
  is "trust comes from the hardware", and a first-seen root is trust from the network.
- **`requireHardwareBoundSigner: false` on the stand to make it work today.** Rejected: that makes
  the signature mean "a holder of this cloud's PKI token", which is not what the voice-over says.
  The stand is rolled instead (SUP-1241).

## Consequences

- Stage 2 needs a `fetch` wrapper over a pinned undici `Agent` (`connect.checkServerIdentity`),
  tested against a rotating-cert fixture. Implemented in SUP-1242 as
  `packages/peer-attestation` and `apps/gate`, with `policy pin-root` in `apps/verify`; the
  rotating-cert test runs a local HTTPS server that swaps its leaf for a sibling under the same
  chain mid-session.
- Stage 4 is blocked until both recording clouds report `hardwareBound: true` on the control
  plane and on a tenant hostname (SUP-1258). First such observation: `cohort-dev`
  (SUP-1262, sp-vm `build-523-release`) on 2026-12-27 — its control plane and two tenant
  hostnames all pass `requireHardwareBoundSigner: true`, with `challengeType: tdx-azure` and
  the root's Azure TDX quote verified through MAA (SUP-1242). The earlier note that no
  application deployment had been observed hardware-bound no longer holds.
- Every lab's pack pins Pharma's cloud root and approved digest, because a lab attests Pharma to
  verify the root passport token (ADR-005).
- The `verify` CLI can re-verify evidence bundles offline because the pinned roots travel in the
  bundle together with their quote verdicts.
- Each party's key binding is attested by the other party's observation; a two-party collusion
  is outside what receipts can disprove (ADR-008).
- Platform follow-ups to file: `quoteVerifier` injection in `verifyHostname`; publishing the
  verifier to npm (ADR-002).
