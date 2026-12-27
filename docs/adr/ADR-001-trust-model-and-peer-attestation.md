# ADR-001: Trust model and peer attestation in both directions

Status: proposed (SUP-1238). Date: 2026-12-27.

## Context

Before a node sends anything to a peer it must know the peer is the approved application running
in a genuine confidential cloud, and before a node serves anything it must know the same about the
caller. The platform publishes signed Deployment Evidence at `/.well-known/swarm-evidence` and
ships a verifier, `@swarm-cloud/swarm-attestation`. The marketplace gatekeeper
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

1. **Outbound** — a `PinnedChannel` per peer: one `https.Agent` whose `checkServerIdentity`
   records the leaf fingerprint on the first connection and rejects any later connection with a
   different leaf. The evidence fetch runs through this agent as the verifier's `fetcher`, with
   `observedTlsFingerprint` = the pinned fingerprint, `trustedRoots` = the roots for that peer's
   cloud from the organization pack, `maxBundleAge` = 5 minutes, `requireHardwareBoundSigner:
   true`. Then `hexDigest(payload.evidenceDigest)` must be one of the pack's approved digests for
   that peer. Then `/.well-known/cohort-agent/identity.json` is fetched over the same agent and
   must be signed by the receipt key it lists and name the same hostname and digest. All A2A
   traffic for the session uses the same agent. A pin failure discards the agent and restarts the
   handshake. Verdicts are cached 30 seconds keyed by `host::digest`.
2. **Inbound** — the `gate` container is the Ingress target and `node` listens on localhost. A
   caller sends `HandshakeHello` naming its evidence host and identity key id; the gate runs the
   outbound check against the caller's host and requires `identity.json` there to list that key;
   the caller then signs a gate nonce bound to both hostnames and the exchange request hash with
   that key. Only after both checks does the exchange request reach `node`.
3. **Key binding** — the client identity key and the receipt key are generated inside the
   workload at start (WebCrypto, non-extractable) and published in `identity.json`, served by the
   node's own gate on the hostname whose TLS leaf is in its Deployment Evidence. The binding is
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
   counter-proposal; ADMITTED otherwise, with a passport scoped to the admitted request.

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

- Stage 2 needs a Node fetch implementation over a pinned `https.Agent` (undici `Agent` with a
  `connect` option or `node:https` wrapped into a `Response`), tested against a rotating-cert
  fixture.
- Stage 4 is blocked until both recording clouds report `hardwareBound: true` for a tenant
  hostname (Q1).
- The `verify` CLI can re-verify evidence bundles offline because the pinned roots travel in the
  bundle together with their quote verdicts.
- Each party's key binding is attested by the other party's observation; a two-party collusion
  is outside what receipts can disprove (ADR-008).
- Platform follow-ups to file: `quoteVerifier` injection in `verifyHostname`; publishing the
  verifier to npm (ADR-002).
