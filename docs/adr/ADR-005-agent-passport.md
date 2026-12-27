# ADR-005: Agent passport — SPIFFE identity, task-bound tokens, scope narrowing

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

When Clinic brings in a lab on Pharma's behalf, the lab must not receive more than Pharma's
original request allowed. The storyboard names SPIFFE identity, a task-bound token and monotone
narrowing, "compatible with the IETF WIMSE draft". There is no SPIRE on the platform and a tenant
Pod cannot be attested by a SPIRE agent.

## Decision

1. **SPIFFE ID**: the stable identity `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>`
   is the Cedar principal and the AuthZEN `subject.id`; the per-instance SVID and the passport
   `sub` append `/<instance>`, random per process start, carried in `subject.properties` and in
   tokens, never in the entity store (this reconciles ADR-003's pack-sourced entities with a
   per-process identity). Trust domain = the node's public hostname; `digest12` = first 12 hex
   characters of the deployment's evidence digest. X509-SVID and JWT-SVID documents follow the
   SPIFFE specifications and are issued by the node itself with its identity key, whose binding
   to Deployment Evidence is ADR-001's. No SPIRE.
2. **Task-bound token**: JWT (ES256), holder-of-key. Claims: `iss`, `sub`, `aud` (SPIFFE IDs),
   `iat`, `exp` ≤ 15 min, `jti`, `cnf.jkt` (holder's identity key thumbprint), `task {id, purpose,
   parentJti, depth}`, `scope {attributeClasses, outputKinds, kMin, kMax, roundingWidthMin,
   notAfter}`, `policy {hash, signer}`, `exchange {hash}`, and on delegation `act {sub}` in the
   RFC 8693 shape. `scope.kMin` and `scope.kMax` are what `passportKMin` / `passportKMax` carry
   into the Cedar context, so both bounds are enforced by policy and replayable by `verify`.
3. **Narrowing rule**, enforced by the issuer and re-checked by every receiver: sets lose members
   only; `kMin` rises only; `kMax` falls only; `roundingWidthMin` rises only; `exp` comes earlier
   only; `depth = parent.depth + 1 ≤ 2`. A violation is a Deny with a receipt.
4. **Verification on receipt**: the full chain travels with the message. Each link is verified with
   the issuer's identity key from that issuer's `identity.json`, obtained when that peer was
   attested, or — for a root issuer the receiver never talked to, such as Pharma seen from a lab —
   fetched and verified through the same pinned-channel check at verification time. **Consequence:
   every lab's organization pack pins Pharma's cloud root and approved digest**, or the lab cannot
   attest Pharma and the root token is unverifiable. The last link's `cnf.jkt` must be the key
   that signed the stored `HandshakeProve`. Adjacent links must narrow.
5. **Wording** everywhere: "compatible with the IETF WIMSE draft". Never "implements WIMSE".

## Alternatives considered

- **SPIRE server + agent inside the Pod.** "Real SPIFFE library" by letter, but the agent would
  attest nothing: the only attestor available in a frozen tenant namespace is a join token the Pod
  generated for itself. That is a stub that pretends, which the quality bar forbids. Rejected.
- **OAuth 2.1 authorization server per organization** issuing the tokens. Another service, another
  image, and the server's trust would again rest on Deployment Evidence; the node is already the
  attested issuer. Rejected for the video; compatible later.
- **Bearer tokens without `cnf`.** A token copied from a lab's logs would be usable by anyone.
  Holder-of-key is what WIMSE moves toward. Rejected.
- **Unbounded delegation depth.** The storyboard has depth 1; a bound of 2 keeps the chain
  verifiable at a glance and removes a class of loops. Rejected.

## Consequences

- `packages/passport` includes a conformance suite against the SPIFFE SVID specifications and a
  property test for the narrowing rule.
- The receiver needs the issuer's identity document for every link; for the lab this means one
  extra attestation of Pharma, which is also a receipt and strengthens the chain shown by `verify`.
- `kMax` in the passport, read by the `within-passport-ceiling` forbid, is what makes Lab B's
  DECLINED exact (ADR-003); `kMin` is read by `within-passport-floor`.
- Pack contents grow by Pharma's root and digest for every lab (section 1 of the architecture).
- The CEO owns the voice-over wording (Q7).
