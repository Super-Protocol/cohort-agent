# `@cohort-agent/peer-attestation`

Peer attestation in both directions (ADR-001, architecture section 2). Before this node sends
anything it has verified the peer's Deployment Evidence over a channel pinned to the TLS leaf it
verified; before it serves anything, `apps/gate` has done the same for the caller and the caller
has proven possession of the key its identity document lists.

## What is in here

| Module | What it is |
|---|---|
| `PinnedChannel` | One undici `Agent` per peer, pinned to the leaf of its first connection. Its `fetch` is the verifier's `fetcher` and the A2A client's `fetchImpl`, so the evidence fetch and every later request share the pin. |
| `PeerVerifier` | The outbound pipeline: pin, evidence, approved digest, identity document. Structured verdicts with reason codes; a 30-second verdict cache keyed `host::digest`. |
| `TrustStore` | Roots and approved digests, read only from an organization pack the privacy officer signed. |
| `buildIdentityDocument` / `verifyIdentityDocument` | `/.well-known/cohort-agent/identity.json`: the node's two public keys, signed by the receipt key it lists. |
| `signHandshakeProof` / `verifyHandshakeProof` | The `HandshakeProve` JWS, bound to the nonce, both hostnames and the exchange request. |
| `NonceStore` | Gate nonces: single use, 60 seconds. |
| `jcs` | RFC 8785 canonicalisation — every hash a signature covers is taken over it. |
| `ReceiptEmitter` | The receipt port. Span names and `cohort.*` attributes are ADR-006 section 7; `packages/receipts` (SUP-1244) provides the signing transport. |

## What is deliberately not in here

- **No trust-on-first-use.** A root enters a node only inside the signed pack, after
  `cohort-agent policy pin-root` verified the TEE quote embedded in it. There is no setter.
- **No `failOpen`, and no way to turn off `requireHardwareBoundSigner` for a peer.** The
  Confidential Router is the one waived endpoint and has its own entry point
  (`verifyModelEndpoint`); a verdict reached under that waiver cannot satisfy a peer check.
- **No boundary decision.** `ADMITTED` and `DECLINED` come from Cedar in `packages/boundary`
  (SUP-1243). This package can only say `VERIFIED`, `BLOCKED` or `ERROR`.

## Testing against it

`@cohort-agent/peer-attestation/testing` exports `FakePeer` — a local process with real TLS, a
real evidence bundle built from the platform verifier's own fixtures, and an identity document —
and `buildPack`, an organization pack signed as the officer would sign it. `FakePeer.rotateLeaf()`
swaps the served certificate for a sibling under the same chain, which is the one thing only a
pinned channel notices.
