# ADR-008: Threat model walk-through of the storyboard

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

The video makes claims a sceptic will test against the repository and the receipts. Each outcome
must be stated with what it proves and what it does not, so that nothing in the voice-over
outruns the evidence.

## Adversaries considered

| Adversary | Capability |
|---|---|
| Host operator of a peer's cloud | Controls the hypervisor and network; cannot read TEE memory |
| Peer organization (honest-but-curious) | Runs the approved code; wants the other side's records, possibly across many sessions |
| Peer organization (malicious) | Runs modified code (Lab C), or replays, or substitutes hostnames |
| Network attacker | Intercepts, delays, replays between clouds |
| A later auditor | Has only the bundle, the repository and the public internet |

## Decision — what each scene proves

### Header: two pinned digests

Proves: both deployments publish fresh Deployment Evidence, hardware-bound signer, chaining to a
root the other side pinned by signed policy, bound to the TLS leaf actually served, with the
evidence digest of the approved listing version for that cloud's API build. With both recording
clouds on the same build the two values are equal by design (ADR-007).

Does not prove: that the images were built from this repository. The SBOM and the published
digest table are evidence toward it; reproducible builds would make it proof and are not in scope.

### ADMITTED (Lab A)

Proves: Lab A's hostname serves evidence passing every check in ADR-001; Lab A proved possession
of a key its attested deployment publishes; both Cedar engines permitted the same canonical
request under signed policies; the passport Lab A received is a strict narrowing of Clinic's,
itself a narrowing of Pharma's; PSI ran with the library and bucketed sizes recorded; the single
`CohortResult` passed the egress gateway with the admitted `k` and width.

Does not prove: that Lab A's data is real (it is synthetic and labelled); that nobody with
cluster-scoped RBAC in Lab A's cloud could reach the Pod (platform caveat,
`deployment-evidence.md`); that the root's TEE quote is current at verification time (verified
at pin time with the collateral cached then, and re-verified by `verify` from that collateral);
that the PSI protocol hides set sizes (it does not; sizes are bucketed in receipts and must not be
claimed as hidden).

### DECLINED (Lab B)

Proves: everything ADMITTED proves about attestation; the real Cedar engine on Lab B's side
returned no matching permit for the proposal at k=10; the one counter-proposal at k=50 was
forbidden by Clinic's engine through the `within-passport-ceiling` policy carrying Pharma's
`kMax: 20`; the policy ids in the diagnostics belong to the signed sets whose meaning hashes both
sides recorded.

Does not prove: that Lab B's policy is stricter in general; only that there was no intersection
for this request. No data crossed in either direction.

### BLOCKED (Lab C)

Proves: Lab C's hostname serves valid, fresh, hardware-bound evidence whose digest is not in the
approved set; the handshake stopped at the digest stage; the exchange request body was never
evaluated and no A2A task message was sent or accepted; the public diff between the two listing
versions is one line in the egress gateway.

Does not prove: that the change is malicious; that Lab C cannot talk to anyone else (nothing here
constrains Lab C's own egress); and "0 bytes" must be said precisely: zero bytes of data —
handshake metadata (hostnames, key id, policy hash, exchange hash) did cross and is in the receipts.

### The model call (scene 2)

Proves: the Confidential Router endpoint served fresh evidence chaining to a pinned root with an
approved digest, over a pinned channel; raw notes never left the perimeter except to that endpoint.

Does not prove: that the Router's evidence signer is hardware-bound. It is not today (azure-prod,
`build395`), `requireHardwareBoundSigner` is waived for this endpoint only, and `verify` prints
`model endpoint signer: not hardware-bound`. The voice-over may say "verified confidential
endpoint"; it may not say the model is attested like the labs.

### The single result (scene 4)

Proves: one `CohortResult` reveals a range above `k` and a bucketed share, nothing finer.

Does not prove: that a sequence of results reveals no more. Shifted criteria across sessions
compose; a pure egress function cannot bound that. The per-requester session budget in `apps/node`
(ADR-004) bounds it, and the voice-over may not claim that suppression and rounding bound a
sequence of answers.

### verify

Proves, offline: every item in ADR-006's step list. The auditor needs only the bundle; the root
quote collateral is cached in it.

Does not prove: against collusion of every party in the session (each party's key binding is
attested by another party's observation; two colluding parties can vouch for each other, and
`verify` prints "attested by observation of <peer>" so the limit is visible); anything about data
that never left a perimeter; that the officer keys belong to real officers (organizational PKI is
out of scope).

## Residual risks and owners

| Risk | Mitigation in design | Residual | Owner |
|---|---|---|---|
| Stand signs evidence with a non-hardware-bound key | `requireHardwareBoundSigner: true` is not a switch for peers | Stage 4 blocked until both recording clouds are at the floor; no tenant deployment observed hardware-bound yet; `tdx-azure` unproven live | DevOps (SUP-1258) |
| Model endpoint not hardware-bound | Waiver for the model endpoint only, recorded and printed | A compromised Router host could read prompts; the pinned digest still catches a changed Router build | CTO (accepted for the video) |
| Repeated-query composition | Session budget per passport chain and per day | Budget is a heuristic, not a differential-privacy guarantee; must not be claimed as one | CTO (Q13) |
| Replay of a handshake proof | Nonce single-use, 60 s, bound to both hostnames and the exchange hash; proof stored | None material | Developer |
| Hostname substitution by a network attacker | Public-CA TLS plus pin plus evidence `hostname` match plus identity `hostname` match | None material | — |
| Peer rotates to a different deployment mid-session | Pin fails → handshake restarts → new digest check | None material | — |
| Configuration bug rendered as a decision | Pre-checks and engine errors are ERROR, never DECLINED | None material | Developer |
| Policy set swapped on a node | Officer signature over the manifest; meaning hash in every receipt; peers compare | A deployer with the officer's private key; organizational, out of scope | CEO (process) |
| Identity-by-publication rather than quote-level key binding | Mutual observation in receipts; upgrade path to `NodeRequestEnvelope` | Two-party collusion | CTO (platform roadmap) |
| Root quote verification depends on BUSL-1.1 WASM | Confined to `pin-root` and `verify`; runtime images never import it (SUP-1260) | Production use of those two tools by third parties before 2028-01-01 | Closed for the pitch; relicensing is a separate product decision |
| Cluster-scoped RBAC in a peer cloud | Platform caveat, stated | Trust in the cloud operator for that one claim | Platform |

## Sentences that may not be spoken

- "Zero bytes" without "of data".
- "The model is attested like the labs" or "hardware-attested model endpoint".
- "Implements WIMSE"; "SPIRE".
- "The lists are never revealed, not even their sizes" (PSI leaks sizes; receipts bucket them).
- "The laboratory cannot learn which patients the Clinic asked about" as a statement about the
  **demonstration**. It is true of the protocol — a PSI run reveals a cardinality and nothing else —
  and false of the corpus: one image carries every organization's dataset, so that one digest
  serves every role (ADR-007 item 6), and `pseudonymOf` is a keyless hash of a guessable local
  reference. Anyone holding the image can enumerate the Clinic's whole pseudonym space offline.
  A production deployment separates the two — each organization's data is its own, and the
  pseudonymisation scheme carries a key the organizations share and the image does not — and
  nothing in the protocol changes when it does. What the storyboard may say is that the *exchange*
  revealed nothing but a count (SUP-1246).
- "Suppression and rounding make the answers safe" as a statement about a sequence of answers.
- "Independently verified" about the root quote without "with the collateral cached at pin time".

## Alternatives considered

- **Claim "0 bytes" literally.** Rejected; the receipts show the handshake metadata.
- **Omit the collusion caveat from `verify` output.** Rejected; `verify` prints the observer.
- **Roll azure-prod so the Router is hardware-bound.** Rejected: a production roll for a demo.

## Consequences

- The Videographer and CEO receive the "may not be spoken" list (Q6, Q7).
- `verify` output lines are fixed by this ADR and ADR-006; the storyboard's last scene reads them.
