# Marketplace listing

`app.yaml` (a `swarm.cloud/v1alpha1 AppDefinition`), the `cohort-agent` Helm
chart under `chart/`, and `versions/labc/app.yaml` — the Lab C listing version
that is seeded to the recording stand's private marketplace and is **never**
merged to the public catalog (ADR-007 items 5 and 7).

The **chart** landed first, in SUP-1269, because the first real node pair had to
be deployed on the development cloud before the recording clouds existed; see
`chart/README.md` for what a deployment supplies and `tests/README.md` for the
checks that keep one listing version to one evidence digest.

## The form is two hostnames and one document

Everything that makes a deployment *this organization* — role, trust roots,
approved digests, policy set, dataset, study brief, model endpoint and its key —
is in the signed organization pack, so none of it is a question on the form. What
is left is the node's hostname, the board's hostname, the pack, and two optional
lines about which peers the board draws.

That is not minimalism. A parameter asking for the role, or for the trust roots,
would be a second copy of something the privacy officer already signed, and the
two copies can disagree; worse, a role rendered into the manifests would make
every role attest to a different digest, so "the version this organization
approved" would silently mean "the version in this organization's role"
(ADR-007 item 6).

The board is **fixed on**, not a switch. It is a container in the Pod and a
second host in the Ingress, so a deployment that serves one renders different
manifests from one that does not — two evidence digests for one listing version,
which is the single property `expectedDigest` rests on.

**The session is fixed too, and for a second reason.** `sessionId` is what every
node files its receipts under and the only key `verify --from <hostnames>` has to
merge their parts by: it resolves the session from the first host it is given and
then asks the rest for a manifest under that id. Unset, a node falls back to
`s-<organization>`, so five organizations publish five sessions, four hosts answer
404, and the bundle is one node — which can never carry anybody else's Deployment
Evidence or policy set, because each of those travels in its own node's part. Like
the board it is in the Pod spec, so it cannot be a parameter without giving one
listing version two digests; unlike the board it has to be the *same* answer in
every deployment that takes part, which only a listing version can say. That
includes the Lab C version: the bundle that shows it refused is missing the
refused node otherwise (SUP-1293).

**`dashboard.pollIntervalMs` is 250 ms here rather than the chart's 1000 ms**, for
the recording rather than for correctness: the PSI panel's `Running` state lasted
913 ms on the recording clouds and the run before it missed the state entirely, so
at the default poll the exchange scene is a coin flip (SUP-1252's dry run). It is
in the Pod spec, so it is the same kind of decision as the session and was
measured in the same version.

## `evidence.expectedDigest`

Measured on 2027-01-01, on the recording clouds, and declared:

| | |
|---|---|
| `cohort-agent` 0.2.5 | `65617c1894f9df14c9606f861c036b6dd7a24c2a1872003f1bba52bc8a5eb60e` |
| `cohort-agent` 0.2.5-labc.1 | `fe364038e8de1bce48dd0a6992e84b22e4cdfe6be7613ef03efda650c259ee8f` |

Pinned to `main` at `38eac85` (Images run 53127495474) and, for the Lab C
version, to `demo/lab-c-patch` at `e6399f3` (run 53131954058) — the same trunk
plus the one line. Each digest is also what the build-provenance attestation
pushed beside it names, resolving to the commit its own run built (SUP-1305),
checked before the pin was written: all nine distinct manifests verify with `gh
attestation verify --bundle-from-oci`, the four that moved on each branch naming
that branch's commit and `guardrails` naming forty-four, both of these among
them.

**`0.2.5` is the version the SUP-1428 check can be run at full strength on, and
`0.2.4` is not.** The strength of that check is an approve the pack does not
already agree with: on this stand the only one is the Clinic approving Laboratory
C's digest, the version nobody's pack carries, which is also the digest the scene
depends on being refused. On `0.2.4` that approve could not be checked to the end
— SUP-1452 made `verify` read the session it admitted as a forged one, because the
bundle restated the pack's trust section while the session had run under the
generation the officer applied, and the authorization step then rebuilt an
evaluated set the decision was never taken against. So SUP-1444 accepted the check
on a revoke-then-approve round trip on Laboratory A, whose generation 3 hashes back
to the pack's trust, and the direct observation stayed owed. It is in this
version's acceptance.

**Eight fixes ride this pin** — everything that landed on `main` between
`f785af6` and `38eac85`, three of them the reason the pin moved:

  SUP-1452  a session opened after a trust apply carries the generation in force
            and `verify` judges its authorization against that generation, not
            against the pack — the fix that makes the approve above checkable
  SUP-1453  a peer's Deployment Evidence is archived where its verdict was
            reached, inbound as well as outbound, so an arc cut short no longer
            publishes a bundle a verifier cannot complete
  SUP-1454  a console whose node serves no study brief says so instead of drawing
            a question form that can never be submitted — the Clinic's Sessions
            screen, which the walkthrough films
  SUP-1448  a passport chain nobody accepted is judged where the bundle ends its
            life rather than at `window.endedAt`, which is the one shape SUP-1441
            did not cover and the reason `s-cohort` over the five answered NOT
            VERIFIED after a node restart
  SUP-1449  the state archive names the part it could not assemble, so the
            officer's private export no longer answers 500 on a node with several
            applied generations
  SUP-1450  a passport chain nobody presented is not held to a `HandshakeProve`
            nobody signed
  SUP-1451  a session's answer is read off the receipt that carried it out, so the
            Sessions screen no longer reads `No answer` for every session before
            the last restart
  SUP-1456  `verify` step 9 decides nothing either, and the docs stop enumerating

**`0.2.4` is the version a session an operator started and then stopped can be
verified on, and `0.2.2` is not** — which is why it, and not `0.2.2`, is what
`0.2.5` is a re-pin of. `0.2.2` reached every exchange the storyboard
needs and `verify --from` over it still answered NOT VERIFIED, for three reasons
that are all product code and none of them a pin — SUP-1437 (an admitted message's
payload filed under the rendered session rather than the one its own `egress.message`
span names, so five required parts were missing), SUP-1438 (after a Pod restart only
the rendered session's bundle was published, so a console-started id answered 404
although its receipts were on the claim) and SUP-1441 (`verify` judged every passport
chain at `window.endedAt`, the extent of every span in the bundle, so a
`session.stopped` written more than fifteen minutes after a passport was issued read
as `passport.expired` for a chain that was valid when it was presented). The third is
why this is a version and not a fourth re-pin: as `0.2.2` stands a session verifies
only if nothing is written to it for the fifteen minutes after its last passport, and
the Stop control on the Sessions screen makes that impossible to arrange on camera.

**Five more fixes ride this pin, and one of them the walkthrough needs.** They
landed on `main` while the first pin of this round was being measured, and the
number is `0.2.4` rather than `0.2.3` because of it:

  SUP-1442  `pinnedRootSchema` capped a root certificate at 20,000 characters and
            every real `pin-root` document is about 21,500, so the console's
            *Import a pinned root* refused 100 % of its input — on every version up
            to and including the superseded `0.2.3`. `ROOT_PEM_MAX_CHARS` is
            64,000 now and the import is in this version's acceptance
  SUP-1428   the agent entities are derived from the approved digests rather than
            restated in the signed store, so the pair SUP-1417 broke cannot come
            apart and *approve a version* in the console takes effect
  SUP-1443   a stop is drawn only for a role the node would carry one out for
  SUP-1445   an authorizing token is filed under the generation it authorized
  SUP-1446   an archive passes the ingress, and a refusal that is not the node's
            is on screen

Earlier numbers: **0.2.4 measured `fe9ec6d4…` and `fb5232e3…`** on the images
built from `f785af6`, and is the record of what the stand ran between 07:48 UTC on
2027-01-01 and this version's redeploy — the version the walkthrough's full re-take
was filmed on (nineteen clips, 09:55–11:15 UTC) and the one the SUP-1428 stand
acceptance ran on. **0.2.3 measured `e3435087…` and `2e818a4c…`** on the images built
from `cd53a929`, was declared, deployed to all five recording organizations and
passed the session acceptance — and was then superseded before it was merged
anywhere, because the pin had to move to `f785af6` to carry SUP-1442. It is the
record of what the stand ran between 06:32 and 07:35 UTC on 2027-01-01, and it is
published on the stand, which is why this is `0.2.4` and not a second `0.2.3`: the
marketplace refuses to redefine a published version (`Version 0.2.3 is already
published. Bump metadata.version to submit a change.`, SUP-108). 0.2.2 measured
`2342f35d…` and `3ac62c54…` on the images built from `62b4afc`; 0.2.1 measured
`6bb70cdf…` and `367075385d…` on the images built from `670ef3d`.

**`0.2.2` existed for the SUP-1417 fix**, and is where the cohort exchanged again
after `0.2.1` could not: every exchange of the recording cohort ERRORed at the Cedar
pre-check, because a `Cohort::Agent` id embeds the first twelve hex of the deployment
digest and the re-pin had moved `trust.approvedDigests` while leaving every entity
store naming the version before it. The pack still verified, the node still started,
the four checks still passed. Two checks hold the pair together from `0.2.2` on, and
they are in these images too: `tools/make-pack.mjs` refuses a store that does not
name the agent of every peer version the pack approves, and the node refuses to start
on one that does not name its own. Beside that fix `0.2.2` carried the peers screen
(SUP-1419), the Sessions screen (SUP-1420), the sign-in page's own copy (SUP-1418),
the retired receipt keys a restarted node publishes (SUP-1430) and the ledger store
that survives one (SUP-1431).

**`0.2.1` existed for one line**, and its two numbers were four image references
apart from `0.2.0`'s and `0.2.0-labc.1`'s respectively. `0.2.0` was
measured and deployed to all five recording organizations and then could not be
signed in to at all — the console asked the realm for `scope=openid profile` and
`organization-identity` 0.1.2 refuses it (below, and ADR-010 §7a item 4). The
chart, the values and the Pod spec are `0.2.0`'s, untouched, which is why this is
the one digest move in this listing's history that can be accounted for reference
by reference: `dashboard` carries the fix, `node` and `gate` moved with SUP-1414,
SUP-1415 and `packages/schemas`, `records-mcp` is a rebuild, and **`guardrails` is
the same digest** — that image's content is a function of `apps/guardrails/` and a
base image pinned by digest and of nothing else, so the registry holds one manifest
for it with eight build-provenance attestations, one per branch tip that rebuilt
it. It is also the same digest on `demo/lab-c-patch`, so the honest and the
demonstration renders differ in four references rather than five.

**What 0.2.0 is, and why the number could not be diffed against 0.1.8's.** This is
the operator console (ADR-010): the Pod gains the `guardrails` container and the
state volume, the chart gains a `PersistentVolumeClaim` and a third Secret, the
public ConfigMap gains the console's origin, and the five images all moved. The
published snapshot is **10 resources, 12,069 bytes** against 0.1.8's 9 and 9,976 —
the tenth is the rails Secret. 0.1.8 could be diffed against a live 0.1.7
deployment resource by resource and shown to differ in four image references;
there is no honest equivalent here, so the number was measured from scratch on
four deployments, two per version, one per cloud.

**The claim object is not in the snapshot.** The platform collects ten kinds —
ConfigMap, Deployment, Ingress, RoleBinding, three Secrets, Service and two
ServiceAccounts — and `PersistentVolumeClaim` is not among them, as `Job` is not.
What is attested is the Deployment's volume, which names the claim and mounts it
at `/var/lib/cohort/state`; the claim's own size and StorageClass are not. That is
a fact about the platform, found by reading the snapshot rather than assumed from
the chart, and it changes nothing the digest claims: the sealed state is defended
by the envelope under `credentials.stateKey` and by the chain in the published
ledger, never by the claim's manifest (ADR-010 §3.2, §6).

**The measurement exercised the console, not only the render.** Both honest packs
named an identity provider, so each node sealed its state onto the claim,
bootstrapped generation 0 and published `console.initialised` with
`reason: state.absent` — read back from
`/.well-known/cohort-agent/ledger/provenance.json` — and each board hostname
answered `307 → /sign-in` on its root, which is §1.5's door in front of every page.
All four Pods came up `Running` with five ready containers and **zero restarts**,
which is both "the claim is `Bound` within the bring-up" (Q18) and the first proof
that the node's new start-up version check agrees with the real sidecar: the
Clinic's pack signs NeMo Guardrails 0.25.0, the image installs 0.25.0, and the node
came up first time. The Clinic ran the sidecar with rails and the three
laboratories ran it inert, and **all four published their own version's number** —
§8.4 witnessed rather than asserted.

Earlier numbers and what they describe: 0.1.2 measured `7b69b70f…` and
`abc21bdb…` on the images built from `3cd989d`, which SUP-1271 moved; 0.1.3
measured `4e1ac523…` and `944883bf…` over a render that set no session; 0.1.4
measured `8721cd64…` and `c9a2619…` on 0.1.3's images; 0.1.5 measured
`4419bae1…` and `1fd2fd87…` on the images built from `3c4eeef`, whose node
archives nothing from a Secret-mounted policy set, so not one Cedar decision of
SUP-1297's five-host session could be replayed and the report stopped at
INCOMPLETE (SUP-1298) — which is the whole reason 0.1.6 exists; 0.1.6 measured
`6aebb6db…` and `a07a53b0…` on the images built from `9494f8d`, which serve the
audit board SUP-1312 replaced; 0.1.7 measured `9221d71d…` and `5632872854…` on
the images built from `7663b71`, the first trunk carrying the product, and is
the record of what the stand ran between 07:49 UTC on 2026-12-30 and this
version's redeploy.

**0.1.8 renders byte for byte what 0.1.7 renders apart from four image
references** — same chart, same values, the same nine resources and the same
9,976 bytes, diffed resource by resource against a live 0.1.7 deployment's own
published snapshot — and is a different number because those four references are
in the render. Three of them moved for a reason in the source and one was
rebuilt from source that did not change (`listing/app.yaml`, the pin comment,
which says which and how that was checked). What moved is the product's
presentation and one line of its data model: the four fixes the CTO gated this
version on — SUP-1336 (the anchor reads as a path, a receipt key stays inside
its column), SUP-1337 (every screen whole at 1440), SUP-1339 (`camera` beside
`lines` in `verify --json`) and SUP-1341 (the agent's conclusion persisted as
node state) — plus the ten presentation fixes that landed beside them
(SUP-1340, SUP-1343, SUP-1344, SUP-1345, SUP-1347, SUP-1349, SUP-1350,
SUP-1352/1353, SUP-1354) and SUP-1355, which gives the Receipts screen a
sentence about the running session and a reader that loads a verify report in
the browser. That is a change to three of the four images, so the version the
QA sweep and the recording run on has to be measured again; SUP-108 forbids
changing a published version in place, so it is a version rather than an edit.

The honest number comes from **two** deployments — a Clinic on `cohort-rec-a`
and a Laboratory on `cohort-rec-b`: two organizations, two clouds, two
namespaces, two pairs of hostnames, two officer keys, two signed packs and two
policy sets. Their published snapshots are **byte-identical**: 9 resources,
9,976 bytes. The demonstration version's comes from two more, one per cloud, and
the whole difference between its snapshot and the honest one is **four lines** —
the four image references, and nothing else. All four were then re-pointed at the
version that declares their number with `adopt-listing-version` and all four
report `matchesExpected: true`.

**Give every Clinic a real Router endpoint — the measurement's as well as the
recording's.** 0.1.5's measurement was the first that did, in `credentials`
beside the signed `trust.model`, and it is what makes a set of deployments a
*session* rather than a set of nodes that greeted each other: the Clinic reasons,
asks the laboratories, and the bundle then carries a `psi.run` span, the
laboratories' archived evidence and 121 `agent.model.call` receipts naming an
endpoint whose own evidence `verify` re-checks offline. Without it the arc stops
at the first handshake and nearly every part of the bundle is missing for a
reason that has nothing to do with the listing (SUP-1293's measurement,
`publish/logs/` on SUP-1297). It costs one `policy pin-root
azure-prod.swarm.superprotocol.dev` and one approved digest, in the Clinic's pack
only, and neither is in the render, so neither moves the number. A measurement
that is not a full cohort — 0.1.8's was four deployments, two per version, and no
sponsor — never runs an arc at all; what settles the version's own verdict there
is `verify --from` over the recording set once it is redeployed, which is where
0.1.8's VERIFIED below comes from.

**0.2.5 has four measurement deployments and five migrated ones**, every one of
them reporting `matchesExpected: true` against the number its own listing version
declares, and **fifteen sign-ins** — officer, operator and viewer on each of the
five, with the role read back from the node's `/api/whoami` rather than off the
screen. Both versions publish **10 resources, 12,069 bytes**; within each version
the two clouds' snapshots are byte-identical, and the two versions differ from each
other — and the honest one from `0.2.4`'s — in exactly the **four image
references**, diffed resource by resource. Of the four that moved, `node` and
`dashboard` carry SUP-1452, SUP-1453, SUP-1454 and SUP-1451, and `gate` and
`records-mcp` are rebuilds of source that did not change; `guardrails` is the same
digest it has been since `0.2.0`.

**The SUP-1428 check at full strength, which is what this version exists for.** As
the Clinic's officer, from the Clinic's console: approve `fe364038e8de…`, the digest
Laboratory C publishes and the Clinic's own pack does not carry. The node answers
**generation 1**, trust hash `sha256/zL3XgHUc…` against the pack's
`sha256/-2_NLkYL…`, receipt `8c2b253c68056032`, signed by the organization key
`ccOhP6ms…` generated inside the enclave rather than by the officer key the pack is
signed with. The Clinic is then restarted (`unpublish → reconfigure → publish`, the
deployed pack sent back unchanged — nothing re-signed) and comes back on generation
1 with Laboratory C approved at two digests. The next arc crosses **`clinic -> lab-c`
ADMITTED** with `lab-c -> clinic` ADMITTED beside it, and the `Cohort::Agent` the
decision names is derived rather than written: the signed store in that bundle
carries nine entities and **no agent at all**, while the evaluated set carries six,
among them
`spiffe://cohort-rec-lab-c…/cohort-agent/node/fe364038e8de` with
`deploymentDigest: fe364038e8de…` — from the approval, not from `entities.json`.
`verify --from` over the five is **VERIFIED** from **five** hosts, 16 of 16 Cedar
decisions reproduced, and the authorization step reads *trust of clinic at
generation 1 … applied through the console by an officer*: the generation in force,
not the pack (SUP-1452). Then the revoke — generation 2, receipt
`1180f628c06dcca9`, the trust hash back at the pack's `sha256/-2_NLkYL…`, because a
revoke-then-approve round trip hashes back to where it started — and `clinic ->
lab-c` is **BLOCKED at `attestation.digest`** again, naming `fe364038e8de…`, with
Laboratory C publishing no part of that session at all. That last state is the
storyboard's, which is why the revoke is part of the check rather than an optional
tidy-up.

**The refusal of Laboratory C is one-sided on this stand, and that is not the same
shape SUP-1444 saw.** The Clinic's own gate refuses Lab C while reading its evidence,
before Lab C is asked anything, so Lab C opens no store and files nothing — where
SUP-1444's Laboratory A case had both organizations approving each other and
therefore a refusal on each side. Nothing on Lab C's side changes when the Clinic
revokes: its pack still approves the digest the Clinic runs.

**The cohort exchanges, and a session an operator stopped verifies.** One arc
started from **Pharma's** console on the migrated set at 11:50:53 UTC replays 26 of
26 Cedar decisions and every exchange the storyboard needs: the sponsor and
Laboratory A ADMITTED, Laboratory B DECLINED on `within-passport-ceiling` and once
more because no boundary policy permits the exchange it proposed, and Laboratory C
BLOCKED on `attestation.digest` naming `fe364038…`, the digest its own version
publishes and nobody approved. The arc's last span is 11:53:45.777; the operator
stopped the session from the Sessions screen at **12:09:27.535, fifteen minutes and
forty-two seconds later**, and `cohort-agent verify --from <the five hostnames>
--trust recordings/2027-01-01-0-2-5/anchor` reports **VERIFIED**, exit code 0: 311
span signatures verify and are bound to each node's digest, **7 passport chains
narrow at every link**, 121 model calls run under NeMo Guardrails 0.25.0 against an
endpoint whose own evidence is re-checked against the `azure-prod` root, and the PSI
result hash matches the `CohortResult` provenance — 0 failures and 0 missing parts.

**An arc cut short verifies too, which `0.2.4` could not manage (SUP-1453).** A
session the operator started and stopped 2.7 seconds later, while the Clinic was
still working, ends with the Clinic's own answer to Pharma *ERROR at
`attestation.pre-check` — engine.failure: session … was stopped by an operator of
this organization*. Its bundle verifies **VERIFIED** and carries
`evidence/pharma.bundle.json`, archived from the verdict the Clinic reached on the
way **in**: the Clinic's published part now holds
`evidence/observed/pharma-3c7857143627.bundle.json` beside it, which is the file
that did not exist on `0.2.4` and the reason a cut-short arc read `INCOMPLETE — 1
required part missing` there.

**Verified again after a restart, and again offline.** The Clinic was restarted
(`unpublish → reconfigure → publish`, which keeps the claim) and every one of the
five hostnames still answers for that session — the console-started id included,
which on `0.2.2` answered 404 (SUP-1438) — and the assembly reports VERIFIED a
second time, with the Clinic's 276 spans verifying under its new receipt key and the
one retired with its earlier lifetime. The same bundle re-checked offline, with no
host reachable, gives the same verdict check for check: the only line that differs
between the two reports is the assembly-time note below.

**A console-started session assembles from four hosts, not five, and that is not a
gap.** Laboratory C is refused at `attestation.digest` by the Clinic reading its
evidence, before Lab C is ever asked anything, so Lab C opens no store for that
session and its manifest answers 404 — `verify` is given five hostnames and says so.
`s-cohort`, the opening act each node runs on its own start-up, is the session that
assembles from all five, because Lab C files its own receipts there.

**Two of the report's steps read `not-proven` on a console-started session where
`s-cohort` reads `ok`.** The identity documents of the four nodes are fetched once
per process lifetime, during the opening act, so it is `s-cohort`'s bundle that
records having observed them; this session's reads *"not attested by observation
here"*, eight lines rather than four, and that is the sentence being exact rather
than a check failing. `verify` distinguishes the two: 0 failures and 0 missing parts
is what VERIFIED means.

**The anchor this verdict was taken against is in this repository**, under
`recordings/2027-01-01-0-2-5/anchor/<organization>/pack.json`: the five deployed
packs with the unsigned `credentials` sibling removed and the `trust` section
untouched, signature included. It is a directory of its own rather than a second
session filed beside `0.2.4`'s, because an anchor is the packs *its own*
deployments ran with and these approve different digests. Three rounds in a row
before `0.2.4` reported a verdict taken against a directory that existed on one
agent host, which is a claim nobody else can check; this one, like `0.2.4`'s, can
be re-run from a fresh clone. `verify` refuses a pack that still
carries a credential and names the file, so the committed directory is its own
check — tried deliberately before committing it:

```console
$ node apps/verify/dist/cli.js verify <bundle> --trust <the packs with credentials>
cohort-agent verify: …/clinic/pack.json carries credentials — key material, by the
name it is under. … Strip the field before committing the pack.
```

**A pinned root a privacy officer imports on screen is accepted, and until
`0.2.4` it was not** (SUP-1442). Checked on that round and not re-run here; what
follows is its record. `pinnedRootSchema` capped the root certificate at
20,000 characters; every document `cohort-agent policy pin-root` writes is about
21,500 — `root-cohort-rec-b.json` is 21,495 — so *Import a pinned root* on the Peers
screen refused 100 % of its input with a schema 400, on every version up to and
including the superseded `0.2.3`. On this one, Laboratory A's officer imports
`root-azure-prod.json` (21,434 characters of PEM, a cloud its own pack does not pin)
and the node answers **trust generation 1**, `root.imported`, receipt
`a2a64710102cbd8f`, fingerprint `sha256/0PuqQXrC…` — signed by the organization
signing key generated inside the enclave and not by the officer key, which is §1's
"the browser authorizes and the enclave signs" as a published record. Importing
`root-cohort-rec-b.json` there answers `422 uncheckable`, naming the subject the
pack already pins: the refusal of a duplicate, which is the node reasoning about a
document it *parsed* — on `0.2.2` the same request never reached that check.

**After one restart each, all five publish their retired per-process keys.**
`identity.json` carries `keys.retiredIdentity[]` and `keys.retiredReceipt[]` with
one entry per earlier lifetime, and `verify` re-checks spans a retired process
wrote against the key the document publishes for it (SUP-1430).

**`0.2.2`'s dashboard and node moved together, and had to** (SUP-1420).
`sessionSummarySchema` gains two **required** fields — `open`, what a stop would
close, and `stoppable`, which is `false` for the session everything unbound files
into — so the sessions list a `0.2.1` node serves does not parse against the
schema a `0.2.2` or later dashboard reads it with, and that container renders the list as a
node it could not read rather than as a node with no sessions. Every image of a
listing version is pinned to one commit and deployed as one Pod, so nothing in
this application can reach that mixture on purpose; what it rules out is the
debugging shortcut of pointing a newer `dashboard` at an older `node` over
`COHORT_NODE_URL`, which is said here because it has been done. The node's own
reader is unaffected in the other direction: an older dashboard ignores two
fields it has no use for.

**On earlier versions the session that carried this verdict was `s-cohort`.** The
five organizations redeployed from 0.1.8 ran one arc on 2026-12-30 and the
five-host assembly of `s-cohort` reported VERIFIED over 385 spans and 22 of 22
decisions; 0.1.7's run reported the same over 337 spans and 17 decisions, 0.1.6's
over 303 spans and 8. From `0.2.2` on the session the acceptance turns on is one an
operator starts from a console, because that is what the walkthrough films, and on
this version that session is the one above.

**`s-cohort` itself does not reach VERIFIED on the `0.2.5` round either, and the
reason is a new one.** SUP-1448 closed the expired-chain half below, but the
rollout's second pass — the re-signing that drops the previous digest — keeps the
claim and therefore keeps the opening act's receipt store, which archived the
**first** pack's trust section. The chain each node publishes now starts at
generation 0 over the **second**, `verify` compares the two since SUP-1452, and all
five refuse to load:

```
× clinic: its trust section does not load — trust/clinic.provenance.json starts at
  generation 0 over sha256/-2_NLkYL…, and the officer-signed section of clinic is
  sha256/bpzc3rHT…
```

Both documents are correct about their own moment — the archived one carries the
nine approved digests of the first pass, the chain the five of the second — and
what is missing is that a node publishes no retired trust section, the way a
restarted node publishes its retired receipt keys (SUP-1430). Filed as its own
issue. It does not touch a session an operator starts after the rollout has
settled, which is every session the recording uses and the one in this round's
acceptance.

**What the `0.2.4` round recorded here, for the record.** Assembled from all five
hosts after that rollout `s-cohort` answered NOT VERIFIED with two families of
refusal worth keeping apart:

- **three passport chains read `passport.expired`** — the SUP-1441 shape in the one
  case that fix does not cover. `verify` now judges a chain at the exchange that
  presented it, off the accepting node's own signed `passport.verify` receipt; a
  chain *nobody accepted* — refused, or superseded before it was presented — records
  no such receipt, so it still falls back to the end of the session window. The
  Clinic's restart wrote a `policy.loaded` into `s-cohort` at 06:55:20, twenty-two
  minutes after the opening arcs ended at 06:33:45 and fourteen after those three
  chains lapsed at 06:41. Filed as SUP-1448 and fixed in this pin; it never touched
  a session an operator started, where every chain has an acceptance on record.
- **one archived evidence document and one missing one** — `s-cohort` is each
  node's own opening act and the rollout moves the five one at a time, so Pharma's
  opening arc at 06:25:37 read and archived the Clinic's evidence while the Clinic
  was still the `0.2.2` deployment it replaced at 06:26:30. Merging that archive
  with the Clinic's current identity document is a genuine mismatch about a genuine
  fact: the bundle spans the migration. A session started after the last
  organization has moved — which is every session the recording uses — cannot
  contain one.

Lines that are `!` rather than `×` and stay that way by design: the three pinned
roots' TCB status, revocation and registry clauses need Intel's collateral and the
measurement registry (`--collateral`, SUP-1268); the Confidential Router's signer is
not hardware-bound and the requirement is waived for it alone; Laboratory C
publishes no archived evidence, because nothing admitted it; the identity documents
were observed in the opening act rather than in this session; and approved peers
that were never asked, because one arc is not a full mesh.

**Which anchor `verify` is given decides what it can say, and only the published
packs are an anchor.** Run with the default — this repository's `policies/` — the
same assembly answers `NOT VERIFIED`, with one line per node reading *"its trust
section is signed by a key the trust anchor does not publish"*. That is a true
statement about the committed demonstration packs: they publish the officer keys
of the committed templates, and a deployment is signed by the officer key its own
privacy officer holds, which never enters this repository
(`policies/README.md`). A bundle carries the key its own trust section is signed
with, so without the officers' own published packs the strongest thing `verify`
could say is that one party agrees with itself. The anchor to give it is each
organization's published `pack.json` minus `credentials`. 0.1.6's session, whose
officers pinned a recording cloud's root in the same way, stopped one step later
at `INCOMPLETE — 11 required parts missing`, every one of them *"the trust anchor
pins no root for cloud …, only its officer did"* — a different sentence about the
same fact.

Four things that are worth knowing before anybody measures this again.

- **Read it from the cloud, not from the render.** `GET
  …/deployments/<id>/evidence` answered `7b69b70f…`; the marketplace's own
  pre-apply `renderDigest` answered `7a745420…` for the same deployments, and a
  deployment's `expectedEvidenceDigest` field is that render value, not the
  listing's declared one. Only the published evidence's `matchesExpected` compares
  against what the listing declares.
- **Declaring the number is a version bump — measure under a prerelease label.**
  The seeder leaves a version that is already published alone (`[seed]
  cohort-agent is already published at this version, left as it is`), so a digest
  added in place never reaches a marketplace that already holds that version
  (SUP-108). The version that is measured therefore cannot be the version that
  declares the number. 0.1.2 paid for that with a patch bump, which left two
  public versions for one pin set; 0.1.3 onward measure under `<version>-rc.1`
  and `<version>-labc.0` instead — stand-only labels, generated from these definitions at
  seed time with `metadata.version` rewritten and `expectedDigest` dropped, never
  committed. The render is what the digest is a property of, and a version label
  is not in the render, so the number a prerelease publishes is the real version's
  number. One version reaches the public catalog, which is what the recording and
  the catalog shipping the same listing version requires.
- **Nothing in the pack moves the number.** On 0.1.6 all five measurement
  deployments had their whole organization pack and policy set re-signed and
  swapped in afterwards — `unpublish → reconfigure → publish`, a full re-render —
  and every digest was unchanged. Role, dataset, peers, approved digests and
  officer all differed between them to begin with. That is what
  `evidence.exclude` claims for the hostname, witnessed for the whole of the
  pack, and it is why a measurement since then signs its packs with the real
  numbers once they are known rather than re-signing afterwards: 0.1.8's four
  measurement deployments carried 0.1.7's digests in their packs throughout and
  published 0.1.8's number anyway.
- **The exclusion entries name `cohort-agent-cohort-agent…`, not
  `cohort-agent…`.** The marketplace names a component's Helm release `<app
  name>-<component name>`, so this chart's `fullname` is
  `cohort-agent-cohort-agent`. The first draft of the listing matched on
  `cohort-agent` and would have displayed exclusions against objects that do not
  exist. Nothing catches that but a published snapshot: the chart's own
  annotations do the real work, so the digest was right either way and only the
  listing page would have lied. The platform appends
  `/metadata/labels/swarm.cloud~1app-deployment-id` to each annotation itself.

### The runbook

```
# 1. Seed this one app as a slice, with repoUrl overridden to the stand's own
#    chart repository. repoUrl is not in the rendered manifests, so serving the
#    identical chart from elsewhere does not move the digest — but the chart
#    CONTENT must be the version the listing pins.
ssh denisbezrukov@20.240.194.2 \
  'docker exec marketplace-api-1 rm -rf /tmp/seed-cohort \
   && docker cp /tmp/seed-cohort marketplace-api-1:/tmp/seed-cohort \
   && docker exec -e SWM_SEED_CATALOG=/tmp/seed-cohort marketplace-api-1 \
        node /app/apps/swarm-marketplace-api/dist/cli/seed.js'
#    `docker cp` into a directory that already exists nests the copy inside it,
#    which seeds the previous slice again and reports success.

# 2. One deployment per recording cloud. Poll `endpoints` until every host reads
#    verified and delegated — the marketplace writes the DNS itself for the
#    `platform` zone — then publish.

# 3. Read what each published, from the cloud. Both must be the same number.

# 4. Declare it under a new version and re-seed.
```

**Restarting a node is `unpublish → reconfigure → publish`, never `unpublish →
publish`.** Unpublish deletes the workloads and publish does not re-apply them:
the space comes back published, the deployment reads `running`, and there are no
pods at all. Measured here, on a node that sat empty for ten minutes while its
peers waited for it.

**The listing's current version is restored with the publishing API**, not by
re-seeding and not by hand, and the path takes the version's **id**, not its
label:

```
GET  /api/v1/organizations/<org>/apps/<listing>/versions        # find the id
POST /api/v1/organizations/<org>/apps/<listing>/versions/<version-id>/publish
```

A label in that position answers `400 Validation failed (uuid is expected)`,
which is a confusing way to read "the version you asked for does not exist".

That is what points the listing back at the honest version after the Lab C
version has been seeded — ADR-007 item 7 called it "republishing the honest
version first" and assumed a new version was needed; it is not. It restores what
a deployment renders and **not** the listing's own card: see "The Lab C version"
below for the title and description the demo version leaves behind.

**Seeding the honest version last does not always restore it, and SUP-1328 is
the case where it did not.** A measurement declares its number under a
prerelease and then seeds the real version so the measurement deployments can
adopt it — which publishes the real version early. Seeding it again at the end
of the Lab C sequence therefore meets a version that is already published and
leaves it alone (`[seed] cohort-agent is already published at this version, left
as it is`), so the listing's current version stays the Lab C one while the card's
title and description — which the seeder rewrites unconditionally — read
honestly. That combination is worse than either failure alone: the card says
"Cohort Agent" and every new deployment renders the demonstration images. **Read
the current version back after the last seed**, and restore it with the call
above when the seed left it where it was.

## The migration of the five recording organizations

Done twice on 2026-12-31 (SUP-1384) — to `0.2.0` and then to `0.2.1` — and three
times on 2027-01-01: to `0.2.2` (SUP-1421), to `0.2.4` (SUP-1439, which deployed
`0.2.3` on the way and superseded it before it was merged) and to `0.2.5`
(SUP-1455), in the order ADR-010 §7 item 3 sets. A reconfigure re-renders the version a deployment was
created from and `POST …/deployments` takes no version at all, so moving listing
version is delete and create, from whichever version is **current** at that moment,
on the **same two hostnames**, which are immutable and pinned by the other four
packs. Two Pod bring-ups of downtime for that organization and none for the rest.

Where they are now:

| | cloud | listing | published evidence |
|---|---|---|---|
| Pharma | `cohort-rec-a` | **0.2.5** | `65617c18…`, `matchesExpected: true` |
| Clinic | `cohort-rec-b` | **0.2.5** | `65617c18…`, `matchesExpected: true` |
| Laboratory A | `cohort-rec-b` | **0.2.5** | `65617c18…`, `matchesExpected: true` |
| Laboratory B | `cohort-rec-b` | **0.2.5** | `65617c18…`, `matchesExpected: true` |
| Laboratory C | `cohort-rec-b` | **0.2.5-labc.1** | `fe364038…`, `matchesExpected: true` |

Six facts worth keeping.

- **Generation 0 is the recorded set.** Each pack was re-signed with the
  demonstration officer key the recorded pack publishes and the policy set is the
  recording's own, byte for byte, so the meaning hash each node bootstrapped is the
  one the 2026-12-30 bundle names — `sha256/W18uro1h…` for four of them and
  `sha256/oesYNkwB…` for Laboratory B, whose set is the one that declines on
  `within-passport-ceiling`. Every node published `console.initialised` at
  generation 0 with `reason: state.absent`, signed by the organization signing key
  it had just generated inside its own perimeter.
- **The sealed chain survives a re-key but not a version move, and both are by
  design.** The second re-signing of each round — the one that drops the previous
  digest from everybody's approved list — goes through
  `unpublish → reconfigure → publish`, which keeps the claim, and it reuses each
  organization's existing `credentials.stateKey`: a fresh key is an envelope the
  node cannot open and therefore a node that will not start. Measured on the 0.2.0
  round, where the generation-0 record's own timestamp predates the re-key by
  minutes. A **listing version** move is delete and create, so the namespace and the
  claim are new and generation 0 is bootstrapped again — which is what §3.1 says it
  does not survive, and why the officer's export and the published ledger exist.
- **Both digests, then one.** The first re-signing of each round approves the
  previous *and* the new digest for every peer, so a migrated node is never BLOCKED
  at `attestation.digest` by a peer that has not moved yet; the second drops the
  old one. Lab C's own digest was never approved by anybody, in any pass — that is
  the scene. Each pass re-anchors every node's applied trust chain: the pack's trust
  section hashes differently, the old chain is archived and a new generation 0 is
  built from the new pack (ADR-010 §3.4). A store that was already open keeps the
  officer-signed section of the pass it was opened in, and `s-cohort` — the opening
  act every node re-opens at start-up — is always such a store. Since SUP-1458 the
  node publishes the superseded chain beside the live one and `verify` lines the two
  up; on an image **without** that fix, `verify --from <the five> --session s-cohort`
  is NOT VERIFIED on every round after the second pass, with one "its trust section
  does not load" per organization and no signature reached.
- **`allowLocalhost` is off on all five identity deployments**, as the hand-off on
  SUP-1378 asked, and it is **digest-neutral**: the chart renders `CLIENT_ORIGINS`
  into a Secret, which the marketplace lifts out of the manifests, so all five still
  publish `8d3b33b3…` with `matchesExpected: true`. A `http://localhost:*` redirect
  is refused by the realm and the board's own redirect URI accepted — checked on the
  authorization endpoint rather than inferred.
- **The acceptance check found a defect on 0.2.0, and that is what it is for.**
  "Sign in as each role" could not be done at all: `/auth/login` asked the realm for
  `scope=openid profile`, and `organization-identity` 0.1.2 removes `profile` from
  the client's scopes so that no name or e-mail reaches an access token (ADR-010
  §3.3). A scope a client may neither default to nor request is an `invalid_scope`
  refusal of the **whole** authorization request, so every one of the five consoles
  answered `error=invalid_scope&error_description=Invalid scopes: openid profile`
  and bounced back to `/sign-in`. The console asks for `openid` alone now — nothing
  is lost, because the one claim it reads about a person is `preferred_username`,
  which that realm maps at the client level for exactly this reason. The committed
  e2e realm was an export of 0.1.1 and still had `profile`, which is why the suite
  passed while the product could not sign in; it carries 0.1.2's two changes now and
  fails on the old scope.
- **Fifteen sign-ins, on 0.2.1, on 0.2.2, on 0.2.3, on 0.2.4 and again on 0.2.5.** Officer, operator and viewer on
  each of the five, in a real browser against each organization's own realm, with the
  role read back from the node's `/api/whoami` rather than off the screen — the
  node's answer to the token is the only thing that says the token was accepted
  rather than merely issued. Every officer enrolled a second factor at the first
  sign-in, which is the conditional OTP of §1 arriving as a required action.
- **An enrolment nobody wrote down is an account only its enroller can use.** The
  realms are their own deployments and survive a listing-version move, so the
  officers' second factors do too — and the secret Keycloak shows once, on the
  CONFIGURE_TOTP page, is the only thing a later round can compute a code from. The
  `0.2.2` round had to delete five `otp` credentials through the admin API and
  enrol again because the enrolment before it was not kept. The secret is written
  down beside the officer keys now; deleting the credential and setting
  `requiredActions: [CONFIGURE_TOTP]` is the way back in when it is not. The `0.2.3`
  and `0.2.4` rounds are the first that cost nothing here: the five secrets kept by
  the `0.2.2` round answered every officer's second factor first time, which is the
  whole point of writing them down. The `0.2.5` round paid for one of the five
  again, and for a reason worth keeping: the walkthrough's re-take re-enrolled
  **Pharma's** officer on camera, so the secret a code can be computed from is the
  one that take wrote down and not the one this directory holds. A second factor
  enrolled anywhere is an account only that enroller can sign in as — the rule
  above, arriving from the other direction. Reset and re-enrolled here in one
  call, and the new secret is written down beside the rest.

### The traps these rounds paid for

`listing/versions/labc/app.yaml` is regenerated from `listing/app.yaml`, so the
`expectedDigest` it inherits is whatever the honest definition held at that moment.
On the first attempt the edit that should have replaced it matched a string that
was no longer there, and `0.2.1-labc.1` was seeded declaring the **honest 0.2.0**
number. `listing/tests/app.sh` cannot catch that: it checks that the two versions
declare *different* numbers, and a stale honest number is different. The stand
caught it in minutes — `matchesExpected: false` on both Lab C measurement
deployments — which is exactly why the runbook reads the number back from the cloud
after declaring it instead of trusting the file. The number is declared on
`0.2.1-labc.2`; `labc.1` stays published on the stand, nothing deploys from it, and
this repository names `labc.2`.

> **Retired by SUP-1428, and that covers the next two paragraphs.** What follows is
> what `0.2.2` and the superseded `0.2.3` were rolled out under, kept because it is
> what happened and because the second of them is how the `0.2.3` round lost twenty
> minutes. From the version that carries SUP-1428 the agents are derived from
> `trust.approvedDigests` at load time and `entities.json` names none, so a re-pin is
> a new pack and **no** regenerated or re-signed policy set — and therefore no stale
> manifest to strand a node on. What the store still has to name is one
> `Cohort::Organization` per approved trust domain, whose `trustDomain` is the
> hostname that peer answers on, and the peers' roles moved into
> `trust.peers[].role`. The `0.2.4` round signed each set once and assembled the
> packs twice, which is the shape from here on: the two passes are about
> `trust.approvedDigests` — both versions while the cohort is half moved, the new one
> alone afterwards — and never about the policy set.

**A re-pin is a regenerated entity store, and nothing in a pack says so.** This is
SUP-1417, and it cost the stand the whole of `0.2.1`: `trust.approvedDigests` moved
and `entities.json` did not, so every `Cohort::Agent` named the version before the
pin, every exchange was refused at the Cedar pre-check as an unknown principal, and
not one of the four start-up checks noticed — the pack verifies, the node starts,
the console works. The two guards of `0.2.2` make that unrepeatable, and the
sequence the rollout runs in is now: regenerate the stores against the digests the
new packs will approve, re-sign each set with the recorded officer key, **then**
assemble. Only `entities.json` is rewritten, so the meaning hash generation 0
records does not move — `sha256/W18uro1h…` for four of them and
`sha256/oesYNkwB…` for Laboratory B, the same values the 2026-12-30 bundle names.

**"Re-sign each set" is a step, not a turn of phrase, and the `0.2.3` round paid to
learn it.** `policy-set.json` is the manifest the officer signed and it lists every
file of the set **by hash**, so a regenerated `entities.json` makes the set stop
loading until `policy-set sign` has rewritten the manifest and the signature over
it. Neither guard above catches a pack built in between: `tools/make-pack.mjs`
checks that `policy-set.sig` covers the `policy-set.json` on disk and that the store
names the right agents, and both are true of a stale manifest whose hash for
`entities.json` is a file that no longer exists. What catches it is the node, on a
cloud, with

```
BoundaryError: policy-set.json does not describe /etc/cohort/policies
  - entities.json: on disk as sha256/8KON72VL…, approved as sha256/1BbiEro0…
```

— four measurement Pods in `CrashLoopBackOff` with the other four containers ready,
which is what it looks like from the marketplace. Reproduce it in thirty seconds by
running the pinned `node` image over the pack and the policy set by hand, which is
how this one was diagnosed: a published cluster space is frozen, so there is no exec
and no logs, and the error never leaves the container otherwise.

**A first start that failed still sealed a key onto the claim, so the repair is
delete and create.** `SigningKeyService` generates the organization signing key and
seals it into the state volume *before* `OrganizationStateService` loads the policy
set, so a node that died on the set above has a claim holding a key sealed under
that pack's `credentials.stateKey`. Re-signing the pack generates a fresh one
(`tools/make-pack.mjs` does unless a spec names one), and `unpublish → reconfigure →
publish` keeps the claim — so the repair that looks cheapest produces a second
CrashLoopBackOff, this time on an envelope the node cannot open, with nothing in the
marketplace to tell the two apart. For a measurement deployment, delete and create:
it is a new namespace and a new claim, and nothing on it is worth keeping.

**A number the stand has published is spent, and that is why `0.2.3` has no entry in
the table above.** The `0.2.4` round is the `0.2.3` round re-pinned: `0.2.3` was
measured, declared, seeded, deployed to all five organizations and put through the
whole session acceptance, and then five fixes on `main` — SUP-1442 among them, which
the walkthrough needs — made the pin move. Keeping the label looked free, because
nothing called `0.2.3` was merged in either repository. It is not free: the
marketplace had the version, and

```console
$ POST …/organizations/<org>/apps   # the definition, metadata.version 0.2.3
409 {"message":"Version 0.2.3 is already published. Bump metadata.version to submit
     a change.","error":"Conflict"}
```

A seed of the same label answers `[seed] cohort-agent is already published at this
version, left as it is`, which is the same refusal without the exit code, so a round
that trusted it would have deployed the new images against the **old** declared
number and read `matchesExpected: false` on all five — the `0.2.1-labc.1` failure
again, one version up. SUP-108 is the rule and this is what it costs: **a re-pin
after the number has been seeded is the next version, not the same one.** Check the
stand's current version list before deciding a label, not only `git log`.

**Seeding a version that is already published leaves the current version where it
is and rewrites the card anyway**, in both directions. On the `0.2.2` round the Lab C
version had been seeded during the measurement, so seeding it again before Lab C's
own deployment left `currentVersion: 0.2.2` while rewriting the app's title to
`Cohort Agent [demo: egress threshold disabled]` — the SUP-1328 combination with
the two halves swapped, and a Lab C created then would have rendered the honest
images. Both moves in this round's order therefore end with
`POST …/versions/<id>/publish`, whose argument is the version's **id**, and with
reading `currentVersion` and the card's title back. The `0.2.3` and `0.2.4` rounds
drove the whole sequence that way — four moves between the honest and the
demonstration version each time, every one of them a seed followed by the publish
call and a read-back — and the card ends at `Cohort Agent` / `0.2.4` with nothing to
repair.

## The Lab C version

`versions/labc/app.yaml` is the same listing, one version later, with one line
changed in `packages/egress/src/rules/k-threshold.ts` — the line that suppresses
a count below the admitted minimum sample size. It exists for one scene: a node
that approved the honest version refuses it, by digest, with the reason on
screen. Confirmed on the stand again on 2027-01-01, on 0.2.5-labc.1, in the arc an
operator started from Pharma's console — the Clinic, whose officer approved
`65617c18…` for every laboratory in its pack:

```
inbound   pharma  ADMITTED  boundary.admitted           Permitted by clinic-aggregates.
outbound  lab-a   ADMITTED  boundary.admitted           Permitted by clinic-aggregates.
outbound  lab-b   DECLINED  boundary.counter-proposal   counter-proposal of 50:
    Forbidden by within-passport-ceiling.
outbound  lab-c   BLOCKED   attestation.digest
    digest.not-approved: cohort-rec-lab-c… attests to fe364038e8de…, which this
    organization has not approved for cloud build api-pin-077ba74c
```

All three laboratories were on the same cloud, at the same cloud build, with
hardware-bound signers and fresh evidence; the only difference between the two
that got as far as the boundary and the one refused before it is which listing
version each runs. Witnessed the same way on 0.1.2, 0.1.3, 0.1.6, 0.1.7, 0.1.8 and 0.2.2.

It is **stand only**. A public listing that disables a privacy control is a bad
artefact even labelled, so it is seeded as a one-app slice to the recording
stand's private marketplace and never reaches the public catalog; what the public
repository shows is the diff (ADR-007 item 7 and its alternatives).

Two things about it that are implementation rather than decision, and are
therefore here rather than in the ADR:

- **Where the branch is cut from.** ADR-007 item 7 cuts `demo/lab-c-patch` from
  the release tag. There is no release tag yet, so it carries the trunk plus the
  one line and is re-cut from the tag at release:

  ```bash
  git diff origin/main -- packages/egress/src/rules/k-threshold.ts   # the scene
  git diff origin/main --stat   # that one file, and nothing else
  ```

  **Re-cut it whenever the trunk's images move, before measuring either version.**
  The two listing versions have to differ in the one line and in nothing else, or
  the refusal on screen is a refusal of some other difference. SUP-1292 re-cut it
  onto `5574899c`, SUP-1297 onto `3c4eeef`, SUP-1300 onto `9494f8d`, SUP-1328
  onto `7663b71`, SUP-1346 onto `a262f38`, SUP-1421 onto `62b4afc` and SUP-1439
  onto `cd53a92`, all with `git merge`, which is
  conflict-free as long as the trunk does not touch `k-threshold.ts`, and `git
  diff origin/main --stat` naming that one file is the check that it worked. The
  honest version pins `main` at the same commit the branch was cut from, so the
  two image sets are built from one
  tree plus one line — and from 0.1.6 on that is checked in the images themselves,
  not only in git: of the layers whose blob digest differs between the two
  versions, unpacked and compared entry by entry, `node` differs in
  `@cohort-agent/egress`'s `k-threshold.ts`, its compiled output, that output's
  source map and its `tsbuildinfo` — ten entries, because pnpm's store holds the
  package under two paths — plus the same two pnpm bookkeeping files
  (`.modules.yaml` and `.pnpm-workspace-state-v1.json`) that are the whole
  difference in `gate` and in `records-mcp`, and `dashboard` differs in 50: the
  Next.js `BUILD_ID`, the manifests that embed it and the `static/<BUILD_ID>`
  directory named after it. Those counts are this round's, re-checked on the four
  references `0.2.5` and `0.2.5-labc.1` differ in.
- **How its images are built.** `image.yml` publishes that branch under
  `:labc-<sha>`, its own namespace, so nothing resolving the trunk's tag can
  reach it, and `:main-<sha>` is unreachable from any branch but `main`. Its
  `ci.yml` is red by design — `packages/egress/test/k-threshold.test.ts` is what
  makes the patch impossible to land by accident (ADR-004) — so this is a
  workflow deliberately building a branch whose tests fail.

**Seeding it makes it the listing's current version**, which every new deployment
renders (`app-publishing.service.ts:200`, `deployments.service.ts:681`). So the
order on the recording day is fixed, and it is the one thing in this directory
that cannot be recovered from by retrying:

1. seed the Lab C version;
2. deploy Lab C;
3. **seed the honest version again** — and seed it, rather than publishing it back
   with the API;
4. deploy Pharma, Clinic, Lab A and Lab B.

Publishing the honest version back does point every later deployment at it, and it
does **not** restore the listing's card: seeding `0.1.2-labc.1` rewrote the
app-level title to `Cohort Agent [demo: egress threshold disabled]` and the
description to `DO NOT DEPLOY THIS VERSION…`, and republishing 0.1.2 left both in
place while the digest and the images served were the honest ones (SUP-1252's dry
run). Those are the words on the card the laboratories are deployed from on
camera. Seeding the honest version last rewrites them; it also publishes it, so
the API call is then only needed when no seed is wanted.

## Checks

```bash
listing/tests/run.sh          # helm lint, golden renders, the chart invariants
UPDATE=1 listing/tests/run.sh # after an intended chart change
listing/tests/app.sh          # the catalog's own suite over both definitions,
                              # plus what only this repository can check
```

`app.sh` does not reimplement the catalog's checks — it stages `listing/` as the
catalog expects to see it and runs `apps/tests/run.sh` from a pinned revision of
`Super-Protocol/swarm-marketplace-catalog`, so the mirror pull request into that
repository cannot fail on something this one never checked. What it adds is the
four things the catalog has no reason to know: the chart version the listing pins
is the chart in this tree, the image allow-list is exactly what the chart renders,
`evidence.exclude` names exactly the pointers the chart annotates, and the Lab C
version differs from the honest one only where ADR-007 item 7 allows.
