# Verify a session yourself

Re-check a Cohort Agent session without an account, a key or access to any
cloud. You need a clone of this repository, Node 22 and pnpm. Everything here
runs offline.

This page describes `main` at `7e5dd0a` and the session recorded on
2026-12-28.

## Check the published recording

```bash
pnpm install --frozen-lockfile
pnpm nx run @cohort-agent/verify:build
node apps/verify/dist/cli.js verify recordings/2026-12-28/s-cohort \
  --trust recordings/2026-12-28/anchor
```

The real output, on a fresh clone:

```text
VERIFIED
✓ Clinic       cohort-rec-clinic.conf-apps.superprotocol.dev  hardware-bound, digest 6aebb6db0e35
✓ Laboratory A cohort-rec-lab-a.conf-apps.superprotocol.dev   hardware-bound, digest 6aebb6db0e35
✓ Laboratory B cohort-rec-lab-b.conf-apps.superprotocol.dev   hardware-bound, digest 6aebb6db0e35
✓ Pharma       cohort-rec-pharma.conf-apps.superprotocol.dev  hardware-bound, digest 6aebb6db0e35
✓ 3 cloud roots pinned by their officers, every node's evidence chains to one
✓ 313 span signatures verify, bound to each node's digest, 4 of 5 re-checked against evidence
✓ Cedar policies replayed, 14 of 14 decisions reproduced
✓ Passport chains narrow at every link, deepest depth 0
✓ Clinic  PSI result hash matches the CohortResult provenance
✓ Clinic -> Pharma        ADMITTED — permitted by clinic-aggregates
✓ Clinic -> Laboratory A  ADMITTED — permitted by clinic-aggregates
✓ Clinic -> Laboratory B  DECLINED — forbidden by within-passport-ceiling
✓ Clinic -> Laboratory C  BLOCKED — digest not approved, 0 bytes of payload
✓ Laboratory A -> Clinic  ADMITTED — permitted by clinic-aggregates
✓ Laboratory B -> Clinic  DECLINED — no boundary policy permits the proposed exchange
✓ Pharma -> Clinic        ADMITTED — permitted by clinic-aggregates
! Root TCB status, revocation and registry: not proven offline (--collateral), 3 roots
! Laboratory C: no archived evidence, no observed key binding — refused, nothing to re-check
! Model endpoint signer: not hardware-bound
! Clinic: its model calls name no guardrails configuration
! 1 approved peer of 1 organization were not asked in this session
  5 nodes, 313 spans, offline re-check against anchor/, 0.8 s
```

Exit code 0. The run took 0.8 s and reached no network.

## Read the verdict

Three marks and three verdicts, and they are not the same thing.

| Mark | Meaning |
| --- | --- |
| `✓` | A check ran and holds |
| `×` | Something is wrong with the bundle |
| `!` | A clause this run could not reach |

| Verdict | Exit | Meaning |
| --- | --- | --- |
| `VERIFIED` | 0 | Every required part is present and every check over it holds |
| `NOT VERIFIED` | 1 | Something was checked and came out wrong |
| `INCOMPLETE` | 3 | Nothing is wrong, and the bundle did not bring everything it has to |
| — | 2 | The command could not run at all |

A stripped bundle and a tampered one are different accusations. Deleting a file
the manifest names is tampering, and reads that way — remove one node's spans
file from a copy of the recording and the first lines become:

```text
NOT VERIFIED
× spans/lab-a.otlp.json is in the manifest and not in the bundle
× lab-a: its spans file is not in the bundle
× message b5feb17a is stored and no egress.message receipt names it
```

`INCOMPLETE` is the other case: a part the bundle never carried at all — a
participant with no spans file, an organization with no signed trust section, an
evidence bundle for a node that took part in an admitted session, or the
archived request behind a Cedar decision.

The verdict is the one line with no mark on it. `✓`, `!` and `×` are checks;
`VERIFIED`, `INCOMPLETE` and `NOT VERIFIED` are not.

## The five `!` lines, and why each is there by design

A `!` is not a failure. It is a clause no bundle can close on its own, printed
rather than hidden.

- **Root TCB status, revocation and registry.** The pinned roots' TEE quotes
  were verified against Intel's collateral, Super Protocol's measurement
  registry and Microsoft Azure Attestation when a human pinned them. Re-checking
  those clauses now needs those services; `--collateral` turns them on.
- **Laboratory C.** It was refused at the digest stage, so nothing admitted it
  and no peer archived its evidence or observed its key. There is nothing to
  re-check, which is what being refused means.
- **Model endpoint signer.** The Confidential Router's evidence signer is not
  bound to measured hardware. `requireHardwareBoundSigner` is waived for that
  one endpoint and for nothing else, and the waiver is printed rather than
  hidden ([ADR-001](adr/ADR-001-trust-model-and-peer-attestation.md) item 6).
- **No guardrails configuration.** None of the recording's `agent.model.call`
  spans carries a rails configuration hash, so the bundle does not say whether
  any rails ran. A deployment is allowed to run none, which is why this is
  printed rather than passed in silence: a node without rails must not read like
  a node with them.
- **Approved peers never asked.** The packs approve more peers than this session
  contacted. One arc is not a full mesh, and the report says which were left
  out rather than implying a mesh.

## A boundary an officer changed half-way through

A session may carry two meaning hashes: the set the node was deployed with, and
the set an officer applied through the console while the session was open. The
bundle is append-only, so it archives both, and each decision is replayed against
the set its own receipt names.

Two checks run over the applied one, and neither of them trusts the node that
applied it on its own word.

- **The signing key is attested by observation.** `identity.json` lists the
  organization signing key, and the *other* node's signed
  `handshake.peer.identity` span records having seen that key id served on the
  hostname whose TLS leaf is in the deployment's evidence. A node does not attest
  itself.
- **The chain reaches the officer.** The set verifies with a signing key that
  document lists, and `provenance.json` carries an unbroken chain of applied
  records back to a set the published officer key signed — each record signed by
  the signing key, each naming its predecessor's policy hash, the role, an opaque
  subject hash and the issuer that authorized it.

The report then carries one line per applied generation. From `apps/verify`'s own
end-to-end run over such a session, where the provider is the suite's local one:

```text
✓ Lab A: boundary applied by an officer, authorized by its identity provider — signed inside the de…
! Lab A: identity provider: not attested
```

`--verbose` prints it in full:

```text
boundary sha256/AGnGV6epBpB2r9iEWSvtnrmqJnvIq0l3dzSV6fKX0hw: applied through the console by an officer, authorized by http://127.0.0.1:37767 (identity attested by the identity provider, not by hardware); signed inside deployment 45ef61b52212
lab-a: the chain names no approved deployment digest for its identity provider, so which provider authorized the change is not attested
```

Read the parenthesis literally. The deployment that signed is attested by
hardware. The person who authorized it is attested by an identity provider, which
is software somebody else runs — and where the organization has not pinned that
provider's own deployment evidence, the second line says so rather than letting
the first imply more than it proves.

Two failures fall out of the same rule, and they are failures rather than
unproven clauses:

- a set signed by a signing key with **no chain** behind it — the forged-set case:
  a set the node signed and never applied;
- a chain whose **origin the anchor's pack does not sign**.

The applied **trust** section — the peers and digests an officer approved at
runtime — is its own chain, checked the same way, and prints its own line. Who
signs what, and what the chain is worth, is
[Identity and authorization](identity-and-authorization.md).

## What the bundle says about the trust in force

A session opened *after* an officer applied a trust generation is admitted and
refused by that generation, not by the officer pack it was deployed with. So its
bundle carries the generation in force: `trust/<org>.applied-trust-g<N>.json` is
the section itself, one file per generation the session could have decided under,
and `trust/<org>.provenance.json` is the chain of records behind them — the trust
chain, beside the boundary's `policies/<org>/provenance.json` and separate from it
because the two link over different documents. `verify` prefers the newest applied
generation over the pack's `trust.approvedDigests` wherever one is present, and
step 2 says in so many words which of the two it checked the session's digest
decisions against. The chain is what makes the absence of a section visible: where
it names a generation whose file is not in the bundle, `verify` reports a missing
part and the verdict is INCOMPLETE — never a clean verdict reached against the
pack, and never a failure either. That organization then decides **nothing
further in the run**: not the per-peer digest check, not the entity set a Cedar
decision was evaluated with, not the model endpoint. The list still in the bundle
is not the one the node used, so a peer it admitted under the missing generation
is not failed as though the bundle had been tampered with, a peer that generation
revoked is not passed as approved, and a Router the imported section approved is
not reported as one its pack declares nowhere. A stripped bundle and a forged one
are different accusations, and a chain that is broken, re-anchored or absent
behind a section that *is* here still FAILS. A bundle that carries no chain at all
is a bundle from a deployment that applies nothing, where the officer's own
section is the whole of its trust.

### A session older than the pack it was opened under

An organization may re-sign its pack, and a re-signed pack is a deliberate reset
that wins: the node archives the chain it was running and builds a new generation
0 from the new pack. A rollout does this twice per round, and the second pass
keeps the state volume — so a store that was already open, such as the opening act
every node re-opens at start-up, ends up holding the officer-signed section of the
lifetime it was opened in beside the chain of the lifetime that followed. The
bundle is append-only, so neither can be replaced by the other, and both are true
about their own moment.

So `trust/<org>.provenance.json` carries the whole history: the section of every
generation of the chain in force, each reachable by its `trustHash`, and every
chain a re-signed pack superseded, with the start that observed the re-signing.
Nothing is re-signed and nothing is dropped. `verify` matches the bundle's
officer-signed section against **any** chain the node has published rather than
against the chain in force alone, and judges each exchange against the generations
that were in force while its evidence could have been presented. Every one of
those chains is anchored at an officer key, and step 2 holds each of them to the
key the trust anchor repository publishes for that organization — a chain checked
against the key the node published beside it proves nothing, and its approvals
would otherwise reach the lists a later step reads. A bundle whose officer-signed
section anchors none of the published chains still FAILS, as does a broken link
inside any of them; a generation the session ran under whose section is nowhere in
the bundle is still the missing part above, not a pass.

A span and not an instant, because the two ends of that comparison are two clocks:
the evidence's `issuedAt` is the checked node's, and a generation's `at` is the
admitting organization's. The span runs to the age at which a deployment's own
verifier refuses an evidence bundle, so nothing outside it can have been the list
in force for the exchange — and being bounded is what keeps it from meaning
"approved at some point in this deployment's history".

It is the generation **number** that identifies nothing across a re-signing: each
chain starts again at 0, so `trust/<org>.applied-trust-g1.json` of two lifetimes is
one name over two documents, and the first write wins. Those files stay, and a
recording made before this is read exactly as it was; what a reader resolves a
generation by is its hash.

## A session older than the Pod that started it

A node's receipt store is on a volume that survives its Pod, so a long recording
holds the spans of several **process lifetimes** of the same deployment. The
identity key and the receipt key are generated inside the workload and die with
the process — that is what binds them to this deployment's evidence — so the spans
of an earlier lifetime are signed by a key the node is not signing with any more.

`identity.json` therefore publishes those keys too, as `keys.retiredIdentity[]`
and `keys.retiredReceipt[]`. Each entry carries the key id, the public key, the
instance that served it and when the node recorded the succession, and `verify`
resolves a span's signer, a handshake proof's signer and a passport's issuer by
key id across the key in force and these.

```text
✓ clinic: 341 span signature(s) verify with receipt key …Vb2M and 1 retired receipt key(s) of earli…
✓ clinic: an earlier process lifetime (instance i-01, receipt key …q7XA) was observed and archived …
```

**What a retired key proves.** Exactly what it proved while it was in force: that
the span, proof or passport it signed was made by the deployment whose document
publishes it — served on the hostname whose TLS leaf is in that deployment's
evidence, observed there by a peer. The list is published by the same signed
document as the key in force, and every key id in it is checked against the
thumbprint of the key beside it, so a document cannot vouch for a signature the
key it names cannot have made.

**What it does not prove.** Nothing about *when* the key stopped being used. A
node cannot know when its predecessor stopped, so `retiredAt` is the start that
found it gone, not the end of that process — a receipt's own timestamp is what
dates the receipt. And a retired key is not a weaker key: no private half is
kept, by this node or anywhere else, so a retired key verifies and never signs.

A peer's archived observation of an earlier lifetime's document travels beside
the node's own, as `identity/observed/<org>-<hash>.json`. It is a file a *peer*
wrote, so nothing in it attributes it to the deployment it names: `verify`
accepts it only where the receipt key it lists is one the host publishes today,
in force or retired, and prints a failure where it is not. The document the
deployment itself publishes always wins over a peer's copy of it, whichever host
the assembler read first.

## The anchor is this repository, not the bundle

A bundle carries the officer **public** key its trust section was signed with. So
a pack, an officer key, a pinned root and a set of evidence bundles produced by
one party all verify against each other and prove nothing. `--trust` is what
holds them to something outside the bundle, and `verify` refuses to start with
no anchor at all.

`--trust` defaults to this repository's `policies/`, which publishes the
demonstration officer keys and no roots — a pinned root is a certificate a human
verified a TEE quote for against a live control plane, so it enters a pack at
deploy time, not at commit time. The recording's officer keys were generated for
the recording and never committed, which is the point: a signature anybody can
reproduce from this repository proves nothing. So the recording publishes the
packs its clouds actually ran with, beside the bundle.

Run it against the default anchor instead and it says so, in as many words:

```console
$ node apps/verify/dist/cli.js verify recordings/2026-12-28/s-cohort
NOT VERIFIED
× Clinic: its trust section is signed by a key the trust anchor does not publish
× Laboratory A: its trust section is signed by a key the trust anchor does not publish
× Laboratory B: its trust section is signed by a key the trust anchor does not publish
× Laboratory C: its trust section is signed by a key the trust anchor does not publish
× Pharma: its trust section is signed by a key the trust anchor does not publish
```

Exit code 1.

### What an anchor pack is, and what it must not carry

`recordings/2026-12-28/anchor/<organization>/pack.json` is each node's **deployed
pack minus `credentials`**. The `trust` section is untouched, signature included:
it is the bytes the officer signed, and comparing them with the copy inside the
bundle is the whole job of an anchor.

The Confidential Router API key travels in `credentials`, an **unsigned
top-level sibling** of `trust` — never under the officer's signature. The signed
section is copied verbatim into the session bundle and published with the
recording, and `verify` re-checks the officer's signature over those bytes, so a
credential inside it would be one that nothing downstream could strip. It
travels in the Clinic's pack and nowhere else.

`verify` refuses an anchor pack that still carries the field, by name:

```console
$ node apps/verify/dist/cli.js verify recordings/2026-12-28/s-cohort --trust ./tampered-anchor
cohort-agent verify: ./tampered-anchor/clinic/pack.json carries credentials — key material, by the name it is under. An anchor pack is the deployed pack minus credentials: the anchor reads organization, officer.kid, officer.jwk and trust.roots, and nothing else in it may be a credential. Strip the field before committing the pack.
```

Exit code 2.

## Check a live session instead

While deployments are still up, each node publishes its own part of the bundle
unauthenticated at
`https://<hostname>/.well-known/cohort-agent/receipts/<session-id>/`. A sceptic
needs the hostnames and nothing else.

```bash
node apps/verify/dist/cli.js verify --from host-1,host-2,host-3,host-4,host-5 \
  --trust <directory of the published anchor packs>
```

`--from` resolves the session from the first host it is given — each node's
index lists the sessions it holds, newest first — then asks the rest for a
manifest under that id. Every deployment that takes part files its receipts
under the **requester's** session id: the node that starts a session mints
`s-<ulid>` and announces it in the handshake, and each responder files its half
of the exchange under it (ADR-010 §5.1). So the no-argument form assembles the
session that started most recently, and an older one is

```bash
node apps/verify/dist/cli.js verify --from host-1,host-2,host-3 --session s-<ulid> \
  --trust <directory of the published anchor packs>
```

A deployment whose console nobody has used still records under the listing's
`COHORT_SESSION_ID`, which is why the listing version fixes that value rather
than the deployment form ([`listing/README.md`](../listing/README.md)).

Nothing goes to the network during the checks themselves. Evidence is replayed
from what the session archived rather than re-fetched: a second observation of a
host that is allowed to change between the two is the gap peer attestation
exists to close, and after the deployments are gone there is nothing to fetch.

## Produce a session yourself, then check that

The recording is one session. You can also make your own, on this machine, and
watch the three outcomes happen rather than reading that they did.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm nx run @cohort-agent/node:test
```

245 tests over 19 files, about 32 seconds. One file is skipped —
`apps/node/src/agent/__tests__/live-router.spec.ts`, the live Confidential
Router check, which needs an endpoint and a key.

Two of those files are the interesting ones.

- `apps/node/src/__tests__/three-peers.e2e.spec.ts` (19 tests) stands five nodes
  up in one process — each a real gate and a real node behind a TLS front — with
  the committed organization packs and the committed officer-signed policy sets,
  and the Clinic puts one proposal to three laboratories. The only fixture under
  it is the platform's Deployment Evidence, which is signed by a cloud's PKI
  against a hardware quote and cannot be produced locally. The pinned channel,
  the evidence and identity checks, the nonce, the ES256 handshake proof, both
  Cedar engines and the receipts are the real thing.
- `apps/node/src/__tests__/cohort-agent.e2e.spec.ts` (19 tests) runs the local
  agent: the sponsor asks, the Clinic reads its own 120 synthetic discharge
  notes through the real MCP server, and the Clinic concludes that the biomarker
  is not in those records and a laboratory is needed. The one stand-in is the
  model, because a test cannot predict a language model's prose; the planning,
  the tool loop, the counting and the decision are the real code.

Run either on its own with `-- --run <path>`.

## Read more of the report

| Flag | What it adds |
| --- | --- |
| `--verbose` | Every one of the hundreds of individual checks, with every value in full, in the order the ten steps ran |
| `--json` | The whole report, every finding of every step, plus the transcript twice: `lines`, the long form with every value in full, and `camera`, the 24-line form printed above — both classified for a machine |
| `--collateral` | Reaches Intel's collateral, the measurement registry and Microsoft Azure Attestation for the pinned roots' embedded quotes |

The default output is held to 24 lines of 100 characters so it can be read off a
video frame. It is a digest rather than a summary: nothing a check refuted,
nothing a bundle left out and no clause the run could not reach is ever dropped.
Where a frame cannot hold everything, passing checks give way — never a `×` and
never a `!` — and an enumeration folds whole, to its own count, before any single
claim does.

What the report checks, and in what order, is
[ADR-006](adr/ADR-006-receipts.md) decision 6. What it proves and what it does
not is in the [FAQ](faq.md).
