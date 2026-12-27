# ADR-005: Agent passport — SPIFFE identity, task-bound tokens, scope narrowing

Status: accepted after review (SUP-1238), implemented in SUP-1247. Date: 2026-12-27.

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

## Implementation notes (SUP-1247)

What the implementation settled that this record left open, and the one place it departs from it.

1. **The draft version.** "Compatible with the IETF WIMSE draft" now cites
   `draft-ietf-wimse-workload-creds-02`, the Workload Identity Token, together with
   `draft-ietf-wimse-http-signature-08`; the two replace the `draft-ietf-wimse-s2s-protocol-07`
   this record was written against. Versions as the IETF datatracker listed them on 2026-12-27.
   The passport is a key-bound JWS-signed JWT whose subject is a SPIFFE ID, which is the WIT's
   shape; the two differences stay deliberate and stay in the wording — WIMSE has no delegation
   chain, and its token comes from an identity server where here the attested workload issues its
   own.

2. **Chain direction.** The **caller** presents the chain, with its `HandshakeProve`; the
   responder verifies it and keeps the link addressed to it, which is what it may later delegate
   from. Decision 2's `cnf.jkt` is therefore the *presenter's* identity key at every link, and
   the adjacency rule `child.iss === parent.aud` is what makes a chain unforgeable in the middle:
   the parent names who may extend it, and only that workload's own key can sign the next link.
   The stage-2 placeholder had the responder mint a passport at ADMITTED; an ADMITTED decision
   now carries the identifiers, hashes and bounds of the passport it was **admitted under**, and
   never a token — the caller issued it and holds it.

3. **Depth.** A root is depth 0 and `passportScope.depth` in an organization pack is read as the
   deepest chain that organization's privacy officer accepts from a caller (pharma 0, clinic 1,
   the labs 2), bounded by `MAX_PASSPORT_DEPTH = 2`. The context's `passportDepth` is the depth of
   the link actually presented, so it is a fact about a verified token rather than a number the
   requester wrote down.

4. **A refused chain is BLOCKED.** Decision 3 calls a violation "a receiver Deny", written before
   ADR-001 item 5 fixed the outcome vocabulary. A forged, widened, expired or unbound passport is
   a caller this node will not serve, and no boundary declined anything — the engine is not even
   asked. Rendering it as DECLINED would put a configuration or attack artefact on screen as a
   privacy decision, which ADR-003 item 4 forbids for exactly this reason. The handshake stages
   gain `passport.*`, named as `PassportStage` names them.

5. **The instance is published.** `identity.json` carries `spiffeId` (stable) **and** `instance`,
   so a receiver derives the same workload SVID a passport names from a document it fetched over
   a pinned channel, instead of taking the instance from the token it is checking. Decision 1 said
   the instance travels "in tokens" and left the document ambiguous; this is that ambiguity
   closed. It adds no security over the key binding — nothing attests one process of an image
   against another — but it makes `iss`, `aud` and the attested peer one comparison.

6. **No SVID documents, which is a departure from decision 1.** This record says X509-SVID and
   JWT-SVID documents "follow the SPIFFE specifications and are issued by the node itself".
   Nothing in this application consumes either: the channel is the platform's pinned TLS, bound
   to Deployment Evidence, and the identity document already publishes the SPIFFE ID with the
   keys. Issuing an SVID document would be a format with no reader — a stub that pretends, which
   the quality bar forbids — so `packages/passport` implements the **ID scheme** and the
   task-bound token and no SVID document, and the conformance suite decision 1's consequences ask
   for is the narrowing and chain suite instead. Reopen this the day something speaks mTLS with
   SVIDs or a WIMSE identity server appears. *CTO: this is the one item of ADR-005 that SUP-1247
   does not deliver as written.*

## Consequences

- `packages/passport` includes a conformance suite against the SPIFFE SVID specifications and a
  property test for the narrowing rule.
- The receiver needs the issuer's identity document for every link; for the lab this means one
  extra attestation of Pharma, which is also a receipt and strengthens the chain shown by `verify`.
- `kMax` in the passport, read by the `within-passport-ceiling` forbid, is what makes Lab B's
  DECLINED exact (ADR-003); `kMin` is read by `within-passport-floor`.
- Pack contents grow by Pharma's root and digest for every lab (section 1 of the architecture).
- The CEO owns the voice-over wording (Q7).
