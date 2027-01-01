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
| `cohort-agent` 0.2.2 | `2342f35d5aa78a39567cc6d6020ea7566de511ea29627f2ad173cfd1c46ac069` |
| `cohort-agent` 0.2.2-labc.1 | `3ac62c54187eb9b2ecfb82a9b26d7464e2f352d5df0864f2bba313ef0dbd6513` |

Pinned to `main` at `62b4afc` (Images run 53077908749) and, for the Lab C
version, to `demo/lab-c-patch` at `4a23afd` (run 53078494793) — the same trunk
plus the one line. Each digest is also what the build-provenance attestation
pushed beside it names, resolving to the commit its own run built (SUP-1305),
checked before the pin was written: all nine distinct manifests verify with `gh
attestation verify --bundle-from-oci`, the four that moved on each branch naming
that branch's commit and `guardrails` naming twenty-four, its own among them.

**`0.2.2` is the version the session chapters can be filmed on.** `0.2.1` could
not be: every exchange of the recording cohort ERRORed at the Cedar pre-check,
because a `Cohort::Agent` id embeds the first twelve hex of the deployment digest
and the re-pin had moved `trust.approvedDigests` while leaving every entity store
naming the version before it (SUP-1417). The pack still verified, the node still
started, the four checks still passed. Two checks now hold the pair together, and
both are in these images: `tools/make-pack.mjs` refuses a store that does not name
the agent of every peer version the pack approves, and the node refuses to start on
one that does not name its own. Beside that fix this version carries the peers
screen (SUP-1419), the Sessions screen (SUP-1420), the sign-in page's own copy
(SUP-1418), the retired receipt keys a restarted node publishes (SUP-1430) and the
ledger store that survives one (SUP-1431).

Earlier numbers: 0.2.1 measured `6bb70cdf…` and `367075385d…` on the images built
from `670ef3d`, and is the record of what the stand ran between 22:43 UTC on
2026-12-31 and this version's redeploy.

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

**0.2.2 has four measurement deployments and five migrated ones**, every one of
them reporting `matchesExpected: true` against the number its own listing version
declares, and **fifteen sign-ins** — officer, operator and viewer on each of the
five, with the role read back from the node's `/api/whoami` rather than off the
screen.

**The cohort exchanges again, and that is what this version exists for.** One arc
on the migrated set replays 14 of 14 Cedar decisions and every exchange the
storyboard needs: the sponsor and Laboratory A ADMITTED, Laboratory B DECLINED on
`within-passport-ceiling` and once more because no boundary policy permits the
exchange it proposed, and Laboratory C BLOCKED on `attestation.digest` naming
`3ac62c54…`, the digest its own version publishes and nobody approved. On `0.2.1`
not one of those was reached.

**`verify --from` over that session is INCOMPLETE, and for a reason in the product
rather than in the pin.** Two things about a session a console started, both found
here and neither fixed by a re-pin:

- its admitted messages' payloads are written to the store of the rendered
  `COHORT_SESSION_ID` rather than to the session's own, so the bundle names one
  required part per admitted message that is in `s-cohort`'s bundle instead
  (`apps/node/src/egress/egress.service.ts` files the span on the caller's
  per-session recorder and the payload on the injected one);
- after a Pod restart the node serves only the rendered session's bundle: the
  console-started id answers 404, although `COHORT_RECEIPTS_DIR` is on the state
  claim and its receipts are still there.

The arc a node runs on its own start-up, filed under `s-cohort`, carries its own
messages and is served after a restart; so the session acceptance of SUP-1430 is
met for that session and not for one an operator starts.

**After one restart each, all five publish their retired per-process keys.**
`identity.json` carries `keys.retiredIdentity[]` and `keys.retiredReceipt[]` with
one entry per earlier lifetime, and `verify` re-checks spans a retired process
wrote against the key the document publishes for it (SUP-1430).

**This version's dashboard and node moved together, and had to** (SUP-1420).
`sessionSummarySchema` gains two **required** fields — `open`, what a stop would
close, and `stoppable`, which is `false` for the session everything unbound files
into — so the sessions list a `0.2.1` node serves does not parse against the
schema this version's dashboard reads it with, and that container renders the list as a
node it could not read rather than as a node with no sessions. Every image of a
listing version is pinned to one commit and deployed as one Pod, so nothing in
this application can reach that mixture on purpose; what it rules out is the
debugging shortcut of pointing a newer `dashboard` at an older `node` over
`COHORT_NODE_URL`, which is said here because it has been done. The node's own
reader is unaffected in the other direction: an older dashboard ignores two
fields it has no use for.

**The session reaches VERIFIED on this version too.** The five recording
organizations redeployed from 0.1.8 ran one arc on 2026-12-30, and
`cohort-agent verify --from <the five hostnames> --trust <the five published
packs>` assembles `s-cohort` from five hosts and reports **VERIFIED**, exit code
0: **385** span signatures verify and are bound to each node's digest, every
node's evidence chains to a root its officer pinned, all five policy sets are
archived and signature-checked, **22 of 22 Cedar decisions are replayed** from
the archived requests and entity sets, passport chains narrow at every link, the
PSI result hash matches the `CohortResult` provenance, seven exchanges replay —
four ADMITTED, Laboratory B DECLINED twice (once on `within-passport-ceiling`
and once because no boundary policy permits the exchange it proposed) and
Laboratory C BLOCKED on `digest.not-approved` with 0 bytes of payload — and the
Clinic's 121 calls to the Confidential Router name an endpoint whose own
evidence is re-checked against the `azure-prod` root. 0.1.7's run reported the
same verdict over 337 spans and 17 decisions, 0.1.6's over 303 spans and 8; the
node files more receipts and asks the boundary more questions at each version,
and nothing in the report regressed.

Four of the report's lines are `!` rather than `×` and stay that way by design:
the three pinned roots' TCB status, revocation and registry clauses need Intel's
collateral and the measurement registry (`--collateral`, SUP-1268); the
Confidential Router's signer is not hardware-bound and the requirement is waived
for it alone; Laboratory C publishes no archived evidence, because nothing
admitted it; and one approved peer of one organization was never asked, because
this session is one arc rather than a full mesh.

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

Done twice on 2026-12-31 (SUP-1384) — to `0.2.0` and then to `0.2.1` — and again on
2027-01-01 to `0.2.2` (SUP-1421), in the order ADR-010 §7 item 3 sets. A reconfigure re-renders the version a deployment was
created from and `POST …/deployments` takes no version at all, so moving listing
version is delete and create, from whichever version is **current** at that moment,
on the **same two hostnames**, which are immutable and pinned by the other four
packs. Two Pod bring-ups of downtime for that organization and none for the rest.

Where they are now:

| | cloud | listing | published evidence |
|---|---|---|---|
| Pharma | `cohort-rec-a` | **0.2.2** | `2342f35d…`, `matchesExpected: true` |
| Clinic | `cohort-rec-b` | **0.2.2** | `2342f35d…`, `matchesExpected: true` |
| Laboratory A | `cohort-rec-b` | **0.2.2** | `2342f35d…`, `matchesExpected: true` |
| Laboratory B | `cohort-rec-b` | **0.2.2** | `2342f35d…`, `matchesExpected: true` |
| Laboratory C | `cohort-rec-b` | **0.2.2-labc.1** | `3ac62c54…`, `matchesExpected: true` |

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
  the scene.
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
- **Fifteen sign-ins, on 0.2.1 and again on 0.2.2.** Officer, operator and viewer on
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
  `requiredActions: [CONFIGURE_TOTP]` is the way back in when it is not.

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

> **Retired by SUP-1428.** What follows is what `0.2.2` was rolled out under and is
> kept because it is what happened. From the version that carries SUP-1428 the
> agents are derived from `trust.approvedDigests` at load time and `entities.json`
> names none, so a re-pin is a new pack and **no** regenerated or re-signed policy
> set. What the store still has to name is one `Cohort::Organization` per approved
> trust domain, and the peers' roles moved into `trust.peers[].role`.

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

**Seeding a version that is already published leaves the current version where it
is and rewrites the card anyway**, in both directions. On this round the Lab C
version had been seeded during the measurement, so seeding it again before Lab C's
own deployment left `currentVersion: 0.2.2` while rewriting the app's title to
`Cohort Agent [demo: egress threshold disabled]` — the SUP-1328 combination with
the two halves swapped, and a Lab C created then would have rendered the honest
images. Both moves in this round's order therefore end with
`POST …/versions/<id>/publish`, whose argument is the version's **id**, and with
reading `currentVersion` and the card's title back.

## The Lab C version

`versions/labc/app.yaml` is the same listing, one version later, with one line
changed in `packages/egress/src/rules/k-threshold.ts` — the line that suppresses
a count below the admitted minimum sample size. It exists for one scene: a node
that approved the honest version refuses it, by digest, with the reason on
screen. Confirmed on the stand again on 2026-12-30, on 0.1.8-labc.1, in the one
arc the five redeployed recording organizations ran — the Clinic, whose officer
approved `b552a2ea…` for every laboratory in its pack:

```
inbound   pharma  ADMITTED  boundary.admitted           Permitted by clinic-aggregates.
outbound  lab-a   ADMITTED  boundary.admitted           Permitted by clinic-aggregates.
outbound  lab-b   DECLINED  boundary.counter-proposal   counter-proposal of 50:
    Forbidden by within-passport-ceiling.
outbound  lab-c   BLOCKED   attestation.digest
    digest.not-approved: cohort-rec-lab-c… attests to b131e9cf9724…, which this
    organization has not approved for cloud build api-pin-077ba74c
```

All three laboratories were on the same cloud, at the same cloud build, with
hardware-bound signers and fresh evidence; the only difference between the two
that got as far as the boundary and the one refused before it is which listing
version each runs. Witnessed the same way on 0.1.2, 0.1.3, 0.1.6 and 0.1.7.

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
  onto `5574899c`, SUP-1297 onto `3c4eeef`, SUP-1300 onto `9494f8d` and SUP-1328
  onto `7663b71` and SUP-1346 onto `a262f38`, all with `git merge`, which is
  conflict-free as long as the trunk does not touch `k-threshold.ts`, and `git
  diff origin/main --stat` naming that one file is the check that it worked. The
  honest version pins `main` at the same commit the branch was cut from, so the
  two image sets are built from one
  tree plus one line — and from 0.1.6 on that is checked in the images themselves,
  not only in git: of the layers whose blob digest differs between the two
  versions, unpacked and compared entry by entry, `node` differs in
  `@cohort-agent/egress`'s `k-threshold.ts` and its compiled output, `gate` and
  `records-mcp` differ in two pnpm bookkeeping timestamps, and `dashboard` in the
  Next.js `BUILD_ID` and the 39 files that embed it.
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
