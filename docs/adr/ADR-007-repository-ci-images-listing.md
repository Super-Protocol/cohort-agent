# ADR-007: Repository layout, CI, image build, SBOM, listing, and the Lab C version

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

The repository is Apache-2.0 and goes public at stage 4 (SUP-1260), is the first example application
in the marketplace catalog, and must let a sceptic check that the standards named in the video
are the libraries in the image. The Lab C scene needs a second listing version whose only
difference is one line. Facts from review: on the stand `currentVersionId` is overwritten by
every publish (`app-publishing.service.ts:200`) and read on deployment creation
(`deployments.service.ts:681`); the evidence digest depends on the collecting cloud's API build
(SUP-711); GHCR packages pushed from a private repository are private.

## Decision

1. **Layout**: `apps/{node,gate,records-mcp,dashboard,verify}`,
   `packages/{peer-attestation,boundary,egress,passport,receipts,psi,schemas}`,
   `policies/{pharma,clinic,lab-a,lab-b,lab-c}`, `data/synthetic/`,
   `listing/{app.yaml,chart,versions/labc}`, `docs/{architecture.md,adr/}`, `.github/workflows/`.
   One Helm chart, `cohort-agent`, one listing component.

   `policies/lab-c/` is the fifth organization and was added in SUP-1243, because
   the end-to-end suite needs a Lab C node to block. Its policy set is **identical
   in meaning** to Lab A's — a test asserts that the two meaning hashes are equal
   — which is the point of the scene: Lab C is refused for the listing version it
   runs, not for its boundary, and the policy files have to say so out loud rather
   than having Lab C quietly borrow Lab A's directory.
2. **Branches and PRs**: `main` is the trunk (no `develop`: a single-product repository), feature
   branches `feature/SUP-<n>-<desc>`, squash merges, CTO merges, no tool attribution anywhere,
   English only. Release tags `v<semver>`.
3. **CI** (`ci.yml`): Biome lint, `tsc --noEmit`, vitest for every package, JSON Schema tests
   against fixtures, Cedar policy tests (the storyboard decisions as golden tests), `verify` over
   the committed fixture bundle. Required for merge. (`vendor-check.yml`, which compared the
   vendored verifier with upstream at the recorded commit, was removed with the copy itself when
   the verifier became an npm dependency — SUP-1271.)
4. **Images** (`image.yml`): `docker buildx` per app, base images pinned by digest, `pnpm fetch`
   from the lockfile in its own stage, the build stage with `--network=none` (the only network at
   build time is the npm registry and the base-image registry). The two offline `pnpm` steps pass
   `--trust-lockfile` (SUP-1248): pnpm's supply-chain verification re-applies `minimumReleaseAge`
   and the trust policy to every lockfile entry by reading the registry metadata mirror, which a
   `--network=none` stage cannot reach for an entry the fetch stage needed no metadata for. The
   lockfile is the trusted base at that point — verified against the registry by `pnpm fetch` in
   the stage above and by CI's own `pnpm install` — so the check is skipped there, not weakened. `linux/amd64` only, buildx
   `provenance=false` and `sbom=false` set explicitly so the pushed object is a single image
   manifest whose digest is what the listing declares and the cloud resolves. That digest is
   attested after the push by `actions/attest-build-provenance` with `push-to-registry: true`
   (SUP-1305), because the catalog's Verify pins job traces every first-party digest to a SLSA
   provenance attestation. The attestation is a referrer of the manifest, like the SBOM, so the
   digest the job summary prints does not move and the two buildx flags stay off; the build then
   reads it back from the registry with `gh attestation verify --bundle-from-oci`, so a push whose
   attestation did not land fails the build that pushed it. On `v*` tags push
   `ghcr.io/super-protocol/cohort-agent/<app>:<tag>`; on `main` push `:main-<sha>` for the stand.
   SBOM with `syft` in SPDX JSON, attached with `oras attach --artifact-type
   application/spdx+json`, checked with `oras discover`, and uploaded as a release asset. Every
   runtime dependency in that SBOM is one the image uses: `@openmined/psi.js` declares four code
   generators as runtime dependencies and `pnpm.overrides` removes them from the tree
   (`pnpm-workspace.yaml`, SUP-1275). Because the PSI module is instantiated on the first session
   and not at import, no other check would notice a prune that went too far, so `ci.yml` plays a
   real two-round session inside the built `node` image and reads back the image's own package
   list (`.github/scripts/psi-in-image.mjs`). The job
   summary prints the digest table that the listing copies. Packages become public together with
   the repository (SUP-1260); until then stand deployments use a temporary pull secret outside the
   listing.

   Two consequences of attesting after the push rather than inside it, both found when the
   catalog's `Verify pins` went red on `main` for three days (SUP-1396):

   *There is a floor, and it is `6e1bbad`.* An image pushed before SUP-1305 landed carries no
   provenance attestation and no later run can give it one — an attestation is signed over the
   digest by the workflow that produced those bytes, and that run is gone. So a listing version
   pinned to digests built before `6e1bbad` can never pass the catalog gate, whatever else is
   right about it. Versions 0.1.6 and 0.1.7 are such versions: 0.1.6 was mirrored to the public
   catalog and kept its trunk red until the mirror moved to 0.1.8. Any version mirrored from here
   on has to be pinned to a run at or after that commit, which every run since 2026-12-29 is.

   *A listing-only commit re-attests whichever images reproduce.* `listing/` and `docs/` are in
   `.dockerignore` and the Images workflow runs on every push to `main`, so the commit that
   re-pins the listing rebuilds the images it has just pinned from a byte-identical build
   context. Whichever of them come out byte for byte the same keep their digest and are attested
   a second time, under that commit: 0.1.8's `gate` and `node` carry attestations from both
   `a262f388` (the run the listing pins) and `f9daf045` (the commit that pinned it), while
   `records-mcp` and `dashboard` do not, because one embeds pnpm timestamps and the other a fresh
   Next.js `BUILD_ID` per build. Nothing here is wrong — the bytes and both statements about them
   are true — but one digest then has more than one source revision, and a reader of the catalog's
   summary sees both. The catalog resolves it by asking whether a *listing's* pins share a
   revision rather than whether each digest has exactly one; the alternative, narrowing this
   workflow's trigger to the paths the build context actually contains, was not taken, because a
   push to `main` that builds nothing is a hole in the record of what `main` builds.
5. **Listing** (`listing/app.yaml`, `swarm.cloud/v1alpha1 AppDefinition`): one component from the
   chart with every image declared by digest; parameters `hostname` (widget `hostname`; chosen
   explicitly at deploy time, never generated, frozen for the recording window because the packs
   name peer hostnames and a park or rename changes the trust domain) and `organizationPack`
   (sensitive; the pack JSON, which carries the Router key in its unsigned `credentials` sibling —
   there is no separate `routerApiKey` parameter; amended by SUP-1296, item 6);
   `resources.min` sized for all four containers; `evidence.exclude`
   for the Ingress host and the public ConfigMap `data`, mirrored by
   `swarm.io/exclude-evidence-fields` in the chart; the chart serves `/.well-known/cohort-agent/`
   and the Agent Card unauthenticated and excludes them from any auth proxy;
   `evidence.expectedDigest` read from two real deployments. Mirrored to
   `Super-Protocol/swarm-marketplace-catalog` by PR through its `apps/tests/run.sh` and
   `charts/tests/run.sh`; the chart repository is append-only.
6. **Everything organization-specific is in a Secret.** Role, policy set, officer key, pinned
   roots with cached collateral (including Pharma's cloud root in every lab's pack), approved
   digests, dataset pointer, Router endpoint and key. Rendered manifests are identical across
   deployments except the excluded hostname fields, so one listing version has **one digest per
   collecting-cloud API build**; both recording clouds run the same API build (SUP-1258), so in
   practice it is one value.

   **Amended by SUP-1296 (2026-12-28):** one Secret, two halves. Everything above stays in the pack
   and under the officer's signature except the Router API key, which is now
   `credentials.modelApiKey`, an unsigned top-level sibling of `trust`. The signed section is
   published — a node copies it verbatim into its session bundle and a recording commits it beside
   the video — so a credential in there is a credential in a public artefact. Nothing about the
   Secret, the chart or the listing parameter changes: the chart treats `organizationPack` as
   opaque JSON, and `tools/make-pack.mjs` writes the key outside `trust` and signs `trust` without
   it. An **anchor pack** is accordingly the deployed pack minus `credentials` rather than minus
   `trust.model`, and the CI gate of item 3 is what holds it (`recordings/README.md`).
7. **Lab C version**: branch `demo/lab-c-patch` from the release tag; one line changed in
   `packages/egress/src/rules/k-threshold.ts`; tag `v<semver>-labc.1` (valid prerelease semver;
   adoption never offers it as an upgrade); the same `image.yml` builds images and SBOM;
   `listing/versions/labc/app.yaml` names those digests with the title suffix "[demo: egress
   threshold disabled]". Seeded to the recording stand's private marketplace as a one-app slice;
   never merged to the public catalog; the public repository shows the diff. **Order**, because
   seeding makes it the listing's current version: deploy Pharma, Clinic, Lab A and Lab B; seed
   the Lab C version; deploy Lab C; check `current_version_id` before any later deployment;
   re-creating an honest node afterwards requires republishing the honest version first.
8. **Synthetic data**: every file under `data/synthetic/` starts with a `SYNTHETIC DATA` header;
   datasets declare `synthetic: true` in Cedar entities; the dashboard shows the marker. Three
   things were added when the corpus was authored (SUP-1248): it is written by
   `data/synthetic/generate.mjs` and CI checks the committed files against the generator byte for
   byte, because the recording's claim is "same data, same criteria, same decision"; the header
   rule is enforced at run time by `loadDataset` and as a test over every file, not only by
   convention; and the corpus travels **in the `records-mcp` image** rather than in a volume, so
   the deployment digest covers the notes as well as the code and the data on screen is the data
   in the attested workload. `data/synthetic/**/*.json` is excluded from the formatter, because a
   formatter editing a generated file would break the byte-for-byte check. Which directory of that
   corpus a deployment serves is the **pack's** `datasetId`, read by `records-mcp` from the pack
   the chart mounts — not a chart value, which would be rendered into the manifest and make every
   role attest to a different digest (item 6). The same reasoning puts the study brief in the pack
   (`trust.study`).

## Alternatives considered

- **Two listings** (`cohort-agent`, `cohort-agent-labc`) instead of two versions. Cleaner for the
  catalog and immune to the `currentVersionId` trap, but the storyboard's point is "same
  application, one line changed"; a version of the same listing says that, and the fixed order
  handles the trap. Rejected.
- **Publishing the Lab C version to the public catalog** as a labelled demo. A public listing that
  disables a privacy control is a bad artefact even labelled. Stand only. Rejected.
- **Per-role parameters rendered into manifests** (`role: clinic`). Every role would attest
  differently and "approved digest" would mean "approved role deployment". Rejected; Secret.
- **A separate `routerApiKey` parameter.** The key would exist in two Secrets. Rejected; pack only.
- **Monolithic image.** One digest to talk about, but the gate's small surface and the MCP
  server's isolation are easier to review as separate images. Rejected.
- **Multi-arch images with default attestations.** The push becomes an index with attestation
  manifests and the digest table would not print what the cloud resolves. Rejected; amd64 only,
  attestations off, SBOM attached explicitly.
- **cosign signatures on images.** Useful, not needed for the claims the video makes (the digest
  is in Deployment Evidence). Optional in stage 4.

## Consequences

- `expectedDigest` can only be filled after two deployments on the stand (stage 4, SUP-1251).
- The Lab C order is a runbook step in SUP-1251 and a line in the recording plan.
- The catalog PR is the application's public debut in the marketplace and follows the catalog's
  own CI; it opens after the repository is public (stage 4).
- The diff between `v<semver>` and `v<semver>-labc.1` is one line and is what appears on screen.
