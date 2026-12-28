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

## `evidence.expectedDigest`

Measured on 2026-12-28, on the recording clouds, and declared:

| | |
|---|---|
| `cohort-agent` 0.1.3 | `4e1ac523646e303596d105c13aa9b008333069337090a9184f8bcd10bd0906fd` |
| `cohort-agent` 0.1.3-labc.1 | `944883bf802695ebac6db1f24a85108e8671c2f55097a75bbb06cd817dbe9de5` |

0.1.2 measured `7b69b70f…` and `abc21bdb…` on the images built from `3cd989d`.
SUP-1271 moved all four of them — the platform verifier comes from npm now — so
those two numbers describe software this listing no longer pins, and 0.1.2 is the
dry-run version rather than the recorded one.

The honest number comes from **three** deployments — a Pharma and a Clinic on
`cohort-rec-a` and a Laboratory on `cohort-rec-b`: three organizations, two
clouds, three namespaces, three pairs of hostnames, three officer keys, three
signed packs and three policy sets. Their published snapshots are
**byte-identical**: 9 resources, 9,929 bytes. The demonstration version's comes
from two, and the whole difference between its snapshot and the honest one is
**four lines** — the four image references, and nothing else.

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
  public versions for one pin set; 0.1.3 measures under `0.1.3-rc.1` and
  `0.1.3-labc.0` instead — stand-only labels, generated from these definitions at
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
version first" and assumed a new version was needed; it is not.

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
  onto `5574899c` with `git merge`, which is conflict-free as long as the trunk
  does not touch `k-threshold.ts`, and `git diff <trunk> --stat` naming that one
  file is the check that it worked.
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

1. deploy Pharma, Clinic, Lab A and Lab B from the honest version;
2. seed the Lab C version;
3. deploy Lab C;
4. point the listing back at the honest version before **any** later deployment,
   with `POST …/apps/<listing>/versions/<version>/publish`. Re-seeding will not
   do it: the seeder leaves a published version alone.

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
