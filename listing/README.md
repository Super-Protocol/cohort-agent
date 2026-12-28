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

Measured on 2026-12-28, on the recording clouds, and declared:

| | |
|---|---|
| `cohort-agent` 0.1.6 | `6aebb6db0e35dc152260b0ec98f84ca3d4bce68ee2e7171796c2527d821ba7b5` |
| `cohort-agent` 0.1.6-labc.1 | `a07a53b0a1669ff5ecb9bd9bac48cef602d436c15f2ab156d24a43a5f721061e` |

Pinned to `main` at `9494f8d` (Images run 52345056342) and, for the Lab C
version, to `demo/lab-c-patch` at `5f48138` (run 52346758899) — the same trunk
plus the one line.

Earlier numbers and what they describe: 0.1.2 measured `7b69b70f…` and
`abc21bdb…` on the images built from `3cd989d`, which SUP-1271 moved; 0.1.3
measured `4e1ac523…` and `944883bf…` over a render that set no session; 0.1.4
measured `8721cd64…` and `c9a2619…` on 0.1.3's images; 0.1.5 measured
`4419bae1…` and `1fd2fd87…` on the images built from `3c4eeef`, whose node
archives nothing from a Secret-mounted policy set. **0.1.6 renders byte for byte
what 0.1.5 renders apart from four image references** — same chart, same values,
the same nine resources and the same 9,976 bytes — and is a different number
because those four references are in the render. One of them moved for a reason
in the source and three were rebuilt from source that did not change
(`listing/app.yaml`, the pin comment, which says how that was checked).

**0.1.5 cannot be verified from**, which is why 0.1.6 exists at all: its node
archives nothing from its policy set, because `recordPolicySet` filtered the
directory listing on `Dirent.isFile()` and the chart mounts the set from a
Secret, whose entries are symlinks into `..data/`. Every node of SUP-1297's
five-host session published an empty policy archive, so not one Cedar decision
of any node could be replayed and the report stopped at INCOMPLETE (SUP-1298).
SUP-108 forbids changing a published version in place, so the fix is a
version.

The honest number comes from **three** deployments — a Pharma on `cohort-rec-a`,
a Clinic and a Laboratory on `cohort-rec-b`: three organizations, two clouds,
three namespaces, three pairs of hostnames, three officer keys, three signed
packs and three policy sets. Their published snapshots are **byte-identical**: 9
resources, 9,976 bytes. The demonstration version's comes from two, and the whole
difference between its snapshot and the honest one is **four lines** — the four
image references, and nothing else.

**Give the measurement Clinic a real Router endpoint.** 0.1.5's measurement was
the first that did, in `credentials` beside the signed `trust.model`, and it is
what makes the five deployments a *session* rather than five nodes that greeted
each other: the Clinic reasons, asks the laboratories, and the bundle then
carries a `psi.run` span, the laboratories' archived evidence and 121
`agent.model.call` receipts naming an endpoint whose own evidence `verify`
re-checks offline. Without it the arc stops at the first handshake and nearly
every part of the bundle is missing for a reason that has nothing to do with the
listing (SUP-1293's measurement, `publish/logs/` on SUP-1297). It costs one
`policy pin-root azure-prod.swarm.superprotocol.dev` and one approved digest, in
the Clinic's pack only, and neither is in the render, so neither moves the
number.

**The session reaches VERIFIED.** With the Router leg in place and the node
SUP-1298 fixed, `cohort-agent verify --from <the five hostnames> --trust
<the five published packs>` assembles `s-cohort` from five hosts and reports
**VERIFIED**: 303 span signatures verify and are bound to each node's digest,
every node's evidence chains to a root its officer pinned, all five policy sets
are archived and signature-checked, **8 of 8 Cedar decisions are replayed** from
the archived requests and entity sets, three passport chains narrow at every
link, the PSI result hash matches the `CohortResult` provenance, six exchanges
replay — four ADMITTED and the two laboratories on the demonstration version
refused — and the Clinic's 121 calls to the Confidential Router name an endpoint
whose own evidence is re-checked against the `azure-prod` root. 0.1.5's run
stopped at `INCOMPLETE — 13 required parts missing`, all of them the empty
policy archive; that is the whole of what this version changed.

Four of the report's lines are `!` rather than `×` and stay that way by design:
the three pinned roots' TCB status, revocation and registry clauses need Intel's
collateral and the measurement registry (`--collateral`, SUP-1268); the
Confidential Router's signer is not hardware-bound and the requirement is waived
for it alone; the two refused laboratories publish no archived evidence, because
nothing admitted them; and 14 approved peers of four organizations were never
asked, because this session is one arc rather than a full mesh.

**Which anchor `verify` is given decides what it can say, and only the published
packs are an anchor.** Run with the default — this repository's `policies/` — the
same assembly answers `INCOMPLETE — 11 required parts missing`, and every one of
the eleven reads *"the trust anchor pins no root for cloud …, only its officer
did"*. That is a true statement about the committed demonstration packs, which
pin no root for a recording cloud: a bundle carries the key its own trust section
is signed with, so without the officers' own published packs the strongest thing
`verify` could say is that one party agrees with itself. The anchor to give it is
each organization's published `pack.json` minus `credentials`.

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
- **Nothing in the pack moves the number.** All five measurement deployments had
  their whole organization pack and policy set re-signed and swapped in
  afterwards — `unpublish → reconfigure → publish`, a full re-render — and every
  digest was unchanged. Role, dataset, peers, approved digests and officer all
  differed between them to begin with. That is what `evidence.exclude` claims for
  the hostname, witnessed for the whole of the pack.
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
re-seeding and not by hand:

```
POST /api/v1/organizations/<org>/apps/<listing>/versions/<version>/publish
```

That is what points the listing back at the honest version after the Lab C
version has been seeded — ADR-007 item 7 called it "republishing the honest
version first" and assumed a new version was needed; it is not. It restores what
a deployment renders and **not** the listing's own card: see "The Lab C version"
below for the title and description the demo version leaves behind.

## The Lab C version

`versions/labc/app.yaml` is the same listing, one version later, with one line
changed in `packages/egress/src/rules/k-threshold.ts` — the line that suppresses
a count below the admitted minimum sample size. It exists for one scene: a node
that approved the honest version refuses it, by digest, with the reason on
screen. Confirmed on the stand on 2026-12-28, in one run of one node — the
Clinic, whose officer approved `7b69b70f…` for every laboratory in its pack:

```
inbound   pharma  ADMITTED  boundary.admitted   Permitted by clinic-aggregates.
outbound  lab-a   ADMITTED  boundary.admitted   Permitted by clinic-aggregates.
outbound  lab-c   BLOCKED   attestation.digest
    digest.not-approved: cohort-rec-m-lab-c… attests to abc21bdbf9f4…, which this
    organization has not approved for cloud build api-pin-077ba74c
```

Both laboratories were on the same cloud, at the same cloud build, with
hardware-bound signers and fresh evidence; the only difference between the one
that was admitted and the one that was refused is which listing version it runs.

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
  onto `5574899c`, SUP-1297 onto `3c4eeef` and SUP-1300 onto `9494f8d`, all with
  `git merge`, which is conflict-free as long as the trunk does not touch
  `k-threshold.ts`, and `git diff origin/main --stat` naming that one file is the
  check that it worked. The honest version pins `main` at the same commit the
  branch was cut from, so the two image sets are built from one tree plus one
  line — and on 0.1.6 that was checked in the images themselves, not only in git:
  of the layers whose blob digest differs between the two versions, unpacked and
  compared entry by entry, `node` differs in `@cohort-agent/egress`'s
  `k-threshold.ts` and its compiled output, `gate` and `records-mcp` differ in
  two pnpm bookkeeping timestamps, and `dashboard` in the Next.js `BUILD_ID`.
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
