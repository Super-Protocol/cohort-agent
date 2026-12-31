# ADR-009: The demo dashboard reads live node state, and every attestation claim on it is a peer's verification

Status: accepted (SUP-1249). Date: 2026-12-27.

Amended by [ADR-010](ADR-010-operator-console-auth-and-applied-boundary.md) (SUP-1375): the board hostname
moves behind an OIDC login, which closes the "board hostname is the organization's own surface to
protect" consequence below; item 6's "no write path" is superseded by the console's applied changes,
enforced and signed by the node.

## Context

The pitch video is a recording of a screen. Its whole claim is that the screen is not a slide
deck: the cards, the four checks, the three outcomes and the receipts are what five deployments
actually did, in the order they did it. A dashboard that drew any of that for the camera would
make the recording worth nothing, and would be impossible to tell apart from one that did not —
which is the reason this is an architecture decision and not a styling one.

The design (SUP-1245) fixed the screen and left the wiring open. Two questions had to be answered
before anything could be drawn:

1. **Where does a card's content come from?** A node knows its own evidence digest, because its
   signed pack carries it. It cannot check its own Deployment Evidence: it would have to fetch its
   own bundle over a channel pinned to a leaf it serves itself, and it has no second opinion about
   whether the signer behind it is hardware-bound or whether the bundle is fresh. "Evidence fresh"
   and "hardware-bound signer" are therefore claims no node can make about itself.
2. **What may a node publish?** A board that shows several organizations has to read several
   nodes. The inside of a perimeter — the records, the counts, the agent's conclusion — is exactly
   what the application exists to keep in. A screen that reached across a boundary to draw a
   richer picture would be the first thing in this system to do so.

## Decision

1. **Two documents per node** (`packages/schemas/src/session.ts`):
   - `PublicNodeStatus`, served by the gate at `GET /public/status`, unauthenticated like the
     identity document and the Agent Card next to it. It carries the node's identity from its
     signed pack, its boundary from its signed policy set, the verdicts **this node reached about
     other nodes**, its handshake outcomes, and the schema and hash of every typed message that
     crossed its boundary. Nothing in it is derived from a record.
   - `NodeSessionState`, served by the node at `GET /internal/session` on localhost, which is the
     public document plus the inside of the perimeter: what the agent read, how much of it there
     was, what it concluded. It reaches the dashboard container of the same Pod and nothing else.

   The gate merges its own inbound verdicts into the public document, because the node cannot have
   them: a caller the gate blocked never reaches the node, and that is the point of the refusal.

2. **Every attestation claim on screen is somebody else's verification.** A card for an
   organization is built from the verdict another node reached about it; its identity and its
   boundary are its own signed pack and policy set, which is the part of the card it can answer
   for. An organization nobody has verified yet has no card at all, rather than a card with three
   unanswered claims on it. The digest on the card is the one a peer **observed** it attesting to,
   not the one it reports about itself.

3. **The projection is fed from the receipt port itself.** `SessionProjection` in `apps/node` is
   written by a tap on the same call that writes the receipts (`TappedReceipts`), and
   `PeerObservations` in `packages/peer-attestation` is the one reader of the verification spans,
   used by the node for the outbound half and by the gate for the inbound one. There is no path
   that puts a value on the screen without having written the receipt for it, and none that writes
   a receipt the screen cannot see.

4. **Absence renders as absence.** Every optional section of the board is present only when the
   node that owns it reported it. The dashboard caches nothing between reads, and when the stream
   drops the board goes with it — a screen that kept drawing a node that had gone away would be
   showing claims nobody can check any more.

5. **The act is derived, never set.** Which scene the board is in is read from what the session
   has done. There is no control that advances it and no timer; if the session stalls, the board
   stalls with it.

6. **The dashboard is a container of the node's Pod** and is read-only: no database, no cache, no
   write path, no state across a restart. It reads its own node and gate over localhost and the
   other organizations over their public status pages, and it streams the composed board to the
   browser over server-sent events so the node addresses stay on the server.

## Consequences

- Scene 1 of the storyboard requires Pharma and the Clinic to have verified each other before
  either card appears. That is the right order — it is the handshake that makes the scene true —
  and it is what the end-to-end test drives.
- A node that is called but never calls holds no pinned channel afterwards; its gate verified the
  caller over a channel it opened for that check and closed. The card's channel claim is therefore
  "this organization is party to a live pinned channel", which either side can report and only the
  side that holds it can.
- Three receipt attributes were added for the screen, and each of them is something a reader of
  the bundle wanted anyway: `peer.hostname` and `exchange.hash` on `handshake.outcome`, so an
  outcome can be attributed to a peer and joined to the evaluation that decided it; `side`, so the
  two halves of a session are not read as one; and `counter.field` / `counter.from` / `counter.to`,
  because the single counter-proposal travelled in a response body and in no span at all.
- Every Cedar policy now carries an `@summary("…")` annotation and the loader refuses a set
  without one. The line on the card is the officer's own, it is part of the Cedar AST, and it
  therefore travels under the same meaning hash as the rule it describes.
- The public status page is a new unauthenticated surface on the gate. It is read-only, it is
  parsed against the published schema by anything that reads it, and what it may contain is
  bounded by this ADR rather than by what happens to be in scope at the time.
- **The board hostname is the organization's own surface to protect.** The perimeter view never
  leaves loopback as a *document* — `/internal/session` is reachable from the dashboard container
  of the Pod and from nowhere on the network — but the dashboard **renders** it, and the chart
  serves the dashboard on `dashboard.hostname` through an Ingress with no authentication in front
  of it. Anyone who knows that hostname can therefore read the inside counts, the model calls and
  the agent's conclusion. For the recording stand, whose every record is synthetic and marked so
  (ADR-007 item 8), that is acceptable and deliberate. It is a consequence and not an implication:
  a node that handles anything but synthetic data must not enable the dashboard without an access
  control in front of that hostname, and the chart is off by default for this reason as much as
  for the digest.
- **The cardinality of the intersection is not published.** `psi.run` records the result's *hash*
  and not the number, because a receipt is published and the count is exactly what the egress
  gateway rounds and thresholds before it may leave (architecture 5.4). It reaches the screen as
  session state inside the perimeter, like the agent's conclusion, and the public status document
  has no field for it — which the schema tests assert, because a field added later would be the
  one place in this application where a raw count crossed a boundary without the gateway.
- **A peer's status page is fetched over web-PKI TLS, not over a pinned channel.** Nothing a peer
  says about itself is treated as attested: the document is parsed against the published schema,
  the identity and boundary on its card are its own officer's signature, and every attestation
  claim beside them is a verdict *somebody else* reached over a pinned channel. The card's claims
  are therefore not transported over the attested channel, and nothing on the screen says they
  were. A status page that lies can change a display name and a policy summary; it cannot change a
  digest, a verdict or an outcome, because it is not the source of any of them.
