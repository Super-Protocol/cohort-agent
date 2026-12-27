# ADR-008: Threat model walk-through of the storyboard

Status: proposed (SUP-1238). Date: 2026-12-27.

## Context

The video makes claims a sceptic will test against the repository and the receipts. Each outcome
must be stated with what it proves and what it does not, so that nothing in the voice-over
outruns the evidence.

## Adversaries considered

| Adversary | Capability |
|---|---|
| Host operator of a peer's cloud | Controls the hypervisor and network; cannot read TEE memory |
| Peer organization (honest-but-curious) | Runs the approved code; wants the other side's records |
| Peer organization (malicious) | Runs modified code (Lab C), or replays, or substitutes hostnames |
| Network attacker | Intercepts, delays, replays between clouds |
| A later auditor | Has only the bundle, the repository and the public internet |

## Decision — what each scene proves

### Header: two pinned digests

Proves: both deployments publish fresh Deployment Evidence, hardware-bound signer, chaining to a
root the other side pinned by signed policy, bound to the TLS leaf actually served, with the
evidence digest of the approved listing version. The two values are equal by design (ADR-007).

Does not prove: that the images were built from this repository. The SBOM and the published
digest table are evidence toward it; reproducible builds would make it proof and are not in scope.

### ADMITTED (Lab A)

Proves: Lab A's hostname serves evidence passing every check in ADR-001; Lab A proved possession
of a key its attested deployment publishes; both Cedar engines permitted the same canonical
request under signed policies; the passport Lab A received is a strict narrowing of Clinic's,
itself a narrowing of Pharma's; PSI ran with the library and sizes recorded; the single
`CohortResult` passed the egress gateway with the admitted `k` and width.

Does not prove: that Lab A's data is real (it is synthetic and labelled); that nobody with
cluster-scoped RBAC in Lab A's cloud could reach the Pod (platform caveat,
`deployment-evidence.md`); that the root's TEE quote is current at verification time (verified
at pin time and re-verified by `verify` with the collateral then available); that the PSI protocol
hides set sizes (it does not; sizes are bucketed in receipts and must not be claimed as hidden).

### DECLINED (Lab B)

Proves: everything ADMITTED proves about attestation; the real Cedar engine on Lab B's side
returned no matching permit for the proposal; the one counter-proposal fell outside the passport's
`kMax` on the Clinic side; the policy ids in the diagnostics belong to the signed sets whose hashes
both sides recorded.

Does not prove: that Lab B's policy is stricter in general; only that there was no intersection
for this request. No data crossed in either direction.

### BLOCKED (Lab C)

Proves: Lab C's hostname serves valid, fresh, hardware-bound evidence whose digest is not in the
approved set; the handshake stopped at the digest stage; the exchange request body was never
evaluated and no A2A task message was sent or accepted; the public diff between the two listing
versions is one line in the egress gateway.

Does not prove: that the change is malicious; that Lab C cannot talk to anyone else (nothing here
constrains Lab C's own egress); and "0 bytes" must be said precisely: zero bytes of payload —
handshake metadata (hostnames, key id, policy hash, exchange hash) did cross and is in the receipts.

### verify

Proves, offline: every item in ADR-006 step list. The auditor needs only the bundle and the
collateral for root quotes.

Does not prove: against collusion of every party in the session (each party's key binding is
attested by another party's observation; two colluding parties can vouch for each other); anything
about data that never left a perimeter; that the officer keys belong to real officers
(organizational PKI is out of scope).

## Residual risks and owners

| Risk | Mitigation in design | Residual | Owner |
|---|---|---|---|
| Stand signs evidence with a non-hardware-bound key | `requireHardwareBoundSigner: true` is not a switch | Stage 4 blocked until both clouds are at the floor | DevOps (SUP-1241) |
| Replay of a handshake proof | Nonce single-use, 60 s, bound to both hostnames and the exchange hash | None material | Developer |
| Hostname substitution by a network attacker | Public-CA TLS plus pin plus evidence `hostname` match plus identity `hostname` match | None material | — |
| Peer rotates to a different deployment mid-session | Pin fails → handshake restarts → new digest check | None material | — |
| Policy set swapped on a node | Officer signature verified at start; hash in every receipt; peers compare | A deployer with the officer's private key; organizational, out of scope | CEO (process) |
| Identity-by-publication rather than quote-level key binding | Mutual observation in receipts; upgrade path to `NodeRequestEnvelope` | Two-party collusion | CTO (platform roadmap) |
| Root quote verification depends on BSL-licensed WASM | Confine to tools if needed | License question | CEO (Q3) |
| Cluster-scoped RBAC in a peer cloud | Platform caveat, stated | Trust in the cloud operator for that one claim | Platform |

## Alternatives considered

- **Claim "0 bytes" literally.** Rejected; the receipts show the handshake metadata and the
  wording in the voice-over is adjusted to "zero bytes of data".
- **Omit the collusion caveat from `verify` output.** Rejected; `verify` prints "attested by
  observation of <peer>" so the limit is visible.

## Consequences

- The Videographer and CEO receive a list of sentences that may and may not be spoken (Q6, Q7).
- `verify` output lines are fixed by this ADR and ADR-006; the storyboard's last scene reads them.
