# FAQ

The questions this application gets asked, answered against the code it runs.
This page describes `main` at `7e5dd0a`.

## Why Cedar?

Three reasons, in the order they mattered.

**A human has to read the rule and approve it.** A clinic's lawyer writes
`release aggregates only when the sample is at least 10 people`, and that
sentence has to survive the trip into a policy a privacy officer signs. Cedar's
typed schema is what makes the policy readable in that form: the
[`Cohort` namespace](../policies/clinic/schema.cedarschema) declares the entity
types, the three actions and one context type, and the engine validates the
policy set against it before anybody signs anything.

**Two independent nodes have to evaluate the same rule identically.** Both sides
evaluate the same canonical request — the requester before it sends, the
responder on receipt — and `ADMITTED` requires a permit on both. That only means
something if the two engines agree. Cedar gives a deterministic decision for a
fixed language version, which is why the language version is inside the meaning
hash and why `verify` can replay every decision offline from the archived
request and entity set. On `@cedar-policy/cedar-wasm` 4.16.0 (Cedar language
4.7) that costs 189 ms of cold start and 2.1 ms per decision, 0.73 ms
pre-parsed (measured, SUP-1240).

**A decision has to be attributable to a named policy.** Cedar's diagnostics
return the policy ids that decided, so a receipt can say *permitted by
`clinic-aggregates`* or *forbidden by `within-passport-ceiling`* rather than
*allowed*. The officer's own `@summary` annotation travels in the same AST, so
the line a screen shows is the line the officer wrote.

OPA with Rego was the alternative — the platform's own pull-attestation
gatekeeper uses it. It was rejected for this boundary because Cedar's typed
schema and validation give the form a lawyer can read
([ADR-003](adr/ADR-003-boundary-model.md), alternatives).

Cedar here is AWS's own engine compiled to WebAssembly and evaluated in-process,
not a rule engine that resembles Cedar. The SBOM names it:
`@cedar-policy/cedar-wasm`.

## Who signs what, now that a console can change the boundary?

Four keys, four jobs, and none of them is held by a browser.

| Signed by | What it signs | Where the key is |
| --- | --- | --- |
| The privacy officer's key, **out of band** | The organization pack and the policy set it carries — generation 0, the anchor every chain starts at | Never enters the deployment; only its public half does |
| The **organization signing key** | Every generation applied afterwards, and the record linking each to the one before | Generated inside the `node` process and held there non-extractably; published in `identity.json` |
| The **receipt key** | Every span the node writes | Per process, non-extractable |
| The **identity key** | The handshake proof a peer checks | Per process, non-extractable |

So nobody may say "the officer signed the boundary" about a change made through
the console. The node signed it, inside the perimeter, on an officer's
authorized request — and the receipt records the issuer that authorized it, the
role, a hash of the subject and a hash of the token.

What the chain of custody rests on is that the officer's key signs the pack, the
pack names the identity provider, the provider authenticates the officer, and the
attested node verifies that token before it signs. The officer's **identity** is
attested by the identity provider and not by hardware; the **signing** is
attested by the deployment's own evidence.
[Identity and authorization](identity-and-authorization.md) is the long form.

## Who can change the boundary?

An officer, signed in through the organization's identity provider, on a
deployment whose signed pack names one.

The role comes from the token claim at the pointer the pack names, and from
nowhere else — not from a request body and not from any list on a screen. Who may
hold the officer role is the organization's own identity governance, in its own
provider. The console records who used the role; it does not decide who has it.

A deployment whose pack names no identity provider has no door and changes
nothing from the console: it reads the boundary, records proposals, and a change
is a new policy set the officer signs out of band.

## Is the officer's key in the browser?

No, and it is not in the deployment either. Only its public half is, as
`pack.officer.jwk`.

Nor is any token in the browser. The dashboard container is the OIDC client: it
exchanges the code on the server and keeps the tokens in a server-side session
that an `HttpOnly`, `SameSite=Lax` cookie references. Browser JavaScript never
holds one.

## Does a boundary change affect a session that is already running?

It ends what was agreed under the old set, and it reaches peers only at their
next handshake.

On apply, the node drops every admitted agreement whose policy hash is not the
new one, and each closure is a `session.closed` receipt with its reason. A run of
this node's own in flight is stopped by the egress gateway, which compares the
admitted session's hash against the engine's before any message leaves and
refuses with `boundary.changed`. A message that then arrives on a closed
agreement meets the path that already exists for a message with no agreement, and
the peer re-handshakes under the new set.

Nothing is pushed to anybody. A peer learns the new meaning hash when it next
announces its own, which is why no screen here says a change takes effect on
peers immediately.

## What happens to my settings if the node restarts, or the host reboots?

A restart keeps them; a host reboot does not.

Every generation an officer applies is written, sealed, to a
`PersistentVolumeClaim` of its own and verified back on the next start. That
claim survives a Pod restart, a reschedule inside the confidential VM, and an
`unpublish` → `reconfigure` → `publish`.

It does not survive two things, and both are the platform rather than this
application: a move to a new listing version, which is a new deployment with a
new and empty claim, and a boot of the confidential VM, whose state disk the
platform wipes and re-encrypts with a fresh key every time. After either, the node
rebuilds generation 0 from the pack and says so in a `console.initialised`
receipt with `state.found: false`.

What carries the applied history across those two is the officer's export of the
state archive, and the published ledger, which peers have already observed. The
export is also why the state volume is never the whole answer: a scheduled export
writes onto the very volume a reboot wipes, so it buys a current archive to
download rather than durability by itself.

## Can the console pin a cloud root?

No. A pinned root is a certificate a human verified a TEE quote for against a
live control plane, and the tool that does it (`policy pin-root`) carries
attestation code under the Business Source License that a runtime image may not
import. There is no trust-on-first-use and no setter: a root reaches a node only
inside the signed pack.

What an officer *can* do at runtime is approve or revoke a peer's **version** for
a cloud whose root the pack already pins. The node applies and signs that like
any other change.

## Why a private set intersection when both sides already run in a TEE?

Because they protect against different things, and only one of them is about
the peer.

A TEE protects a computation from the infrastructure it runs on: the host
operator controls the hypervisor and the network and cannot read the memory.
Peer attestation extends that to the other organization — it proves the peer is
running code whose digest your privacy officer approved, inside a confidential
environment chaining to a root your officer pinned.

Neither answers the question a laboratory actually asks, which is: *once I have
correctly attested the clinic's node, what does that node get to learn from me?*
The adversary the design takes seriously is the honest-but-curious peer
organization — running exactly the approved code, wanting the other side's
records, possibly across many sessions
([ADR-008](adr/ADR-008-threat-model.md), adversaries). Attestation makes what the
peer runs accountable. It does not make the inputs you hand that code safe to
hand over.

Computing the overlap in one enclave would mean one party sending its patient
identifiers to another party's node. With a private set intersection neither
party sends identifiers at all: the client learns one number — how many of **its
own** identifiers the peer also holds — and the server learns nothing, because
`revealIntersection` is `false` on both sides and the server sorts its response
so that no match maps back to a client item. `psi-cardinality` in the boundary
model is exactly that flag.

It is also the property that survives a bad assumption. If the confidential
environment on one side turned out to be less confidential than believed, the
protocol still did not carry the identifiers.

**What it does not do.** Set sizes are inferable from message lengths in every
candidate protocol, so they are not a secret this application can keep.
`PsiRound` carries no sizes, receipts record a bucket
(`psi.input_size_self_bucket`), and nobody here may claim that set sizes are
hidden. The cardinality that comes out is then suppressed below the admitted
`k` and rounded into the admitted bucket by the egress gateway — a separate
control, in [`packages/egress`](../packages/egress/README.md).

## What does "compatible with the WIMSE draft" mean?

It means the token shape and the binding model are the draft's, and that this is
not an implementation of the draft.

A Workload Identity Token in `draft-ietf-wimse-workload-creds-02` is a
key-bound, JWS-signed JWT whose subject is a SPIFFE ID. So is an agent passport
here: ES256, `typ: cohort-passport+jwt`, `cnf.jkt` holder-of-key binding
(RFC 7800), a SPIFFE ID as `sub`, and `exp` at most fifteen minutes out.

Two things are different, and they are the reason the wording is `compatible
with` rather than `implements`.

- **WIMSE has no delegation chain.** The passport does: `act` (RFC 8693),
  `child.iss === parent.aud`, bounded depth, and a scope that can only narrow —
  sets lose members only, floors rise only, ceilings and expiry fall only.
- **The issuer is not an identity server.** In WIMSE the token comes from one.
  Here the attested workload issues its own, with a key generated inside the
  workload at start and bound to the deployment's evidence.

For the same reason the wording is always `SPIFFE identity` and never `SPIRE`.
There is no SPIRE agent and no SPIRE server: a SPIRE agent cannot attest a
tenant Pod on this platform, and a SPIRE server inside the Pod would attest
nothing. The node *is* the issuer for its own trust domain, which is its
hostname.

[`packages/passport`](../packages/passport/README.md) has the full claim set and
the five rules a receiver applies.

## What do the receipts prove, and what do they not?

Every decision a node takes is an OpenTelemetry span, signed with a receipt key
generated inside the workload and published in the node's identity document. The
bundle is standard OTLP JSON: a customer opens it with their APM tool, and a
third party re-checks it with `cohort-agent verify` and no help from us.

**What they prove.** Which decisions each node took, in which order, under which
policy set and against which evidence digest — signed by keys bound to attested
deployments. Specifically: each node's Deployment Evidence against the roots its
peers pinned, the stored TLS leaf and the approved digests; each identity
document against its own receipt key and against another node's signed
observation of it; every span signature; every Cedar decision, replayed from the
archived request and entity set against the policy set whose meaning hash the
receipt names; every passport chain and its narrowing; every message that
crossed a boundary, against its schema and against the `k` and width the
handshake admitted; the PSI result hash against the `CohortResult` provenance;
and the outcome of every peer the packs approve, with its reason.

**What they do not prove.**

- **That the answer is clinically correct.** A receipt records that a decision
  was taken under a named policy. It is not a statement about medicine.
- **Anything about the data.** Receipts carry hashes, policy ids, reasons and
  bucketed sizes. They do not reveal records, and they are not evidence that any
  particular record exists.
- **Anything about a node nobody contacted.** The report says which approved
  peers were never asked rather than implying a full mesh.
- **That the images were built from this repository.** The SBOM and the
  published digest table are evidence toward it; reproducible builds would make
  it proof and are not in scope.
- **Anything against collusion of every party in the session.** Each party's key
  binding is attested by another party's observation, so two colluding parties
  can vouch for each other. `verify` prints *attested by observation of `<peer>`*
  so the limit is visible rather than silent.
- **That a sequence of answers reveals no more than one answer.** Shifted
  criteria across sessions compose, and a pure egress function cannot bound
  that. The session budget of
  [ADR-004](adr/ADR-004-a2a-messages-and-egress-gateway.md) decision 7 — three
  results per passport chain and ten per requester and day — is the design for
  bounding it, and it is a heuristic rather than a differential-privacy
  guarantee either way. Today it is not enforced: the gateway takes a budget with
  every message, and the node has no counter behind it, so each exchange is sent
  with the one result that exchange is spent by.
- **That the officer keys belong to real officers.** An organizational PKI for
  officer signatures is out of scope.

[Verify a session yourself](verify-a-session.md) is the procedure;
[ADR-006](adr/ADR-006-receipts.md) decision 6 is the full step list;
[ADR-008](adr/ADR-008-threat-model.md) states what each outcome proves and does
not, scene by scene.

## Why is a verified bundle held against this repository rather than against itself?

Because a bundle carries the officer **public** key its trust section was signed
with. A pack, an officer key, a pinned root and a set of evidence bundles all
produced by one party verify against each other and prove nothing — the
strongest thing a self-anchored check could say is that one party agrees with
itself.

So `verify` requires a trust anchor outside the bundle and refuses to start
without one. A forger can copy a public officer key; it cannot sign a trust
section with one. The same reasoning puts the session window in the signed span
timestamps rather than in the manifest: the manifest is not signed, and a reader
who could widen the window could make any evidence fresh and any passport
unexpired. A passport chain is then judged at the instant one of those spans
records a node accepting it, not at the end of the window — a link lives fifteen
minutes, and a session stays open as long as its operator leaves it open. A chain
nobody accepted, because a peer refused it or a retry replaced it, is judged
where the spans record its life ending instead; only a chain the bundle says
nothing about at all is held to the end of the window. A chain the bundle has no
record of being presented — superseded by a retry, or unmentioned — is not asked
for the `HandshakeProve` its holder key signed either: the request body travels
with that proof, so a leg turned away before the prove round was never presented
and no proof of it was ever signed. The chain is still verified and still held to
narrowing, and `verify` counts the ones it could not ask on one line. A chain a
peer accepted or refused was presented, so its proof is still required of the
bundle.

## Why was one laboratory `BLOCKED` and another `DECLINED`?

They were refused by different things, and the distinction is the point.

Laboratory B was **declined by policy**. Both sides attested each other
successfully. Its Cedar engine then returned no matching permit for a proposal
at `minSampleSize: 10` — its own floor is 50 — and the one counter-proposal at
50 was forbidden on the clinic's side by `within-passport-ceiling`, carrying the
sponsor's delegated `kMax: 20`. No data crossed in either direction. It does not
follow that Laboratory B's policy is stricter in general; only that there was no
intersection for this request.

Laboratory C was **blocked by attestation**. Its evidence was valid, fresh and
hardware-bound; its digest was not in the clinic's approved set, because it runs
a different listing version — the same trunk plus one line in the egress
k-threshold rule. The handshake stopped at the digest stage, the exchange
request body was never evaluated, and no task message was sent or accepted.

"Zero bytes" has to be said precisely: zero bytes **of data**. Handshake
metadata — hostnames, key id, policy hash, exchange hash — did cross, and it is
in the receipts.

A fourth result, `ERROR`, exists for a failed pre-check or a failed engine, and
is never rendered as a boundary decision. A configuration bug must not look like
a privacy decision.

## Is the model attested like the nodes?

No, and the report says so on every run. The Confidential Router endpoint serves
fresh evidence chaining to a pinned root with an approved digest, over a pinned
channel — so "verified confidential endpoint" is accurate. Its evidence signer
is **not** bound to measured hardware. `requireHardwareBoundSigner` is waived for
that one endpoint and for nothing else, there is no switch that waives it for a
peer, and `verify` prints `Model endpoint signer: not hardware-bound` rather
than hiding it.

Raw notes leave the organization's perimeter for one destination only: that endpoint.

## Is the data real?

No. Every dataset in this repository is synthetic and labelled as such, in
[`data/synthetic/README.md`](../data/synthetic/README.md). The clinic's 120
discharge notes and the laboratories' identifier sets are generated. Nothing
here is derived from a patient record.
