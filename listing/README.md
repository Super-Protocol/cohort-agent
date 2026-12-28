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

Not declared yet, and the comment in `app.yaml` says what it takes. In short:

- it is **read from a deployment**, `GET <cloud>/api/v1/deployments/<id>/evidence`,
  never from the marketplace's pre-apply render. The two were measured side by
  side on `cohort-dev` and disagreed — `d4c540a9…` rendered against `bba21bbf…`
  published, with `matchesExpected: null` (SUP-1269);
- it is **a property of the pinned image set**, and that set is final: both
  changes the stage-4 order put ahead of this definition are in it — SUP-1274
  (`321cc72`) and SUP-1275 (`b3826df`), both ancestors of
  `ae30ef12e2cbbe871347a633f59651d3ac3b995a`, the commit these digests were
  built from;
- it is **a property of the image reference**, registry host included, so a
  deployment pulling the same code from a mirror produces a different number.
  The GHCR packages are private while the repository is (SUP-1260), and that is
  the one thing left standing between this listing and a measured digest — not
  the code, and not the clouds, which are up, connected and empty.

### The runbook, once a recording cloud can pull the images

```
# 1. Seed this one app as a slice. The chart may come from the stand's own
#    repository rather than the catalog's: repoUrl is not in the rendered
#    manifests, so serving the identical chart from elsewhere does not move the
#    digest. The chart CONTENT must be the version this listing pins.
ssh denisbezrukov@20.240.194.2 \
  'docker exec -e SWM_SEED_CATALOG=/tmp/seed-cohort marketplace-api-1 \
     node /app/apps/swarm-marketplace-api/dist/cli/seed.js'

# 2. Two deployments, one on each recording cloud, with the hostnames the packs
#    name. Poll the hostname list until it names both hosts, write DNS, poll
#    until each reads verified and delegated, then publish (marketplace skill,
#    "the hostname list is the critical path").

# 3. Read what each published, from the cloud, inside marketplace-api-1 so the
#    encrypted access token never moves:
GET <cloud baseUrl>/api/v1/deployments/<cloudDeploymentId>/evidence
    → { digest, jws, snapshot, matchesExpected }

# 4. Both answers must be the same number. Declare it as expectedDigest, bump
#    metadata.version, and re-seed: a version already published is left alone,
#    so the new number only reaches the marketplace under a new version.
```

Both recording clouds run the same cloud API build (SUP-1258), and the evidence
digest depends on that build (SUP-711), so the two deployments owe one value
rather than two. `confidential-s3` 0.1.12 publishes the same `evidenceDigest` on
both of them, which is that property witnessed on another application before this
one relies on it.

The packs the recording runs with name each node's own expected digest, so the
order is: deploy with provisional packs, read the digest, re-sign the packs with
it, and reconfigure. A published cluster space refuses a workload change, so each
reconfigure is `unpublish → reconfigure → publish` and costs a pod bring-up
(marketplace skill, trap 9).

## The Lab C version

`versions/labc/app.yaml` is the same listing, one version later, with one line
changed in `packages/egress/src/rules/k-threshold.ts` — the line that suppresses
a count below the admitted minimum sample size. It exists for one scene: a node
that approved the honest version refuses it, by digest, with the reason on
screen.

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
  git diff origin/main --stat   # that file, and image.yml until this PR lands
  ```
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
4. check `current_version_id` before **any** later deployment — re-creating an
   honest node after this needs the honest version republished first.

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
