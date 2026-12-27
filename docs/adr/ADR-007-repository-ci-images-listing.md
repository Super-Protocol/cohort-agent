# ADR-007: Repository layout, CI, image build, SBOM, listing, and the Lab C version

Status: proposed (SUP-1238). Date: 2026-12-27.

## Context

The repository is public after the CEO's decision, is the first example application in the
marketplace catalog, and must let a sceptic check that the standards named in the video are the
libraries in the image. The Lab C scene needs a second listing version whose only difference is
one line.

## Decision

1. **Layout**: `apps/{node,gate,records-mcp,dashboard,verify}`,
   `packages/{peer-attestation,boundary,egress,passport,receipts,psi,schemas,vendor/swarm-attestation}`,
   `policies/{pharma,clinic,lab-a,lab-b}`, `data/synthetic/`, `listing/{app.yaml,chart,versions/labc}`,
   `docs/{architecture.md,adr/}`, `.github/workflows/`. One Helm chart, `cohort-agent`, one
   listing component.
2. **Branches and PRs**: `main` is the trunk (no `develop`: a single-product repository), feature
   branches `feature/SUP-<n>-<desc>`, squash merges, CTO merges, no tool attribution anywhere,
   English only. Release tags `v<semver>`.
3. **CI** (`ci.yml`): Biome lint, `tsc --noEmit`, vitest for every package, JSON Schema tests
   against fixtures, Cedar policy tests (the storyboard decisions as golden tests), `verify` over
   the committed fixture bundle. Required for merge.
4. **Images** (`image.yml`): `docker buildx` per app, base images pinned by digest, `pnpm fetch`
   from the lockfile, no build-time network beyond the registry; on `v*` tags push
   `ghcr.io/super-protocol/cohort-agent/<app>:<tag>`; on `main` push `:main-<sha>` for the stand.
   SBOM with `syft` in SPDX JSON, attached as an OCI referrer and as a release asset. The job summary
   prints the digest table that the listing copies.
5. **Listing** (`listing/app.yaml`, `swarm.cloud/v1alpha1 AppDefinition`): one component from the
   chart with every image declared by digest; parameters `hostname` (widget `hostname`),
   `organizationPack` (sensitive; the signed pack JSON), `routerApiKey` (sensitive);
   `resources.min` sized for all four containers; `evidence.exclude` for the Ingress host and the
   public ConfigMap `data`, mirrored by `swarm.io/exclude-evidence-fields` in the chart;
   `evidence.expectedDigest` read from two real deployments. Mirrored to
   `Super-Protocol/swarm-marketplace-catalog` by PR through its `apps/tests/run.sh` and
   `charts/tests/run.sh`; the chart repository is append-only.
6. **Everything organization-specific is in a Secret.** Role, policy set, officer key, pinned
   roots, approved digests, dataset pointer, Router key. Rendered manifests are identical across
   deployments except the excluded hostname fields, so one listing version has one digest.
7. **Lab C version**: branch `demo/lab-c-patch` from the release tag; one line changed in
   `packages/egress/src/rules/k-threshold.ts`; tag `v<semver>-labc.1`; the same `image.yml` builds
   images and SBOM; `listing/versions/labc/app.yaml` names those digests with the title suffix
   "[demo: egress threshold disabled]". Seeded to the recording stand's private marketplace as a
   one-app slice. Never merged to the public catalog; the public repository shows the diff.
8. **Synthetic data**: every file under `data/synthetic/` starts with a `SYNTHETIC DATA` header;
   datasets declare `synthetic: true` in Cedar entities; the dashboard shows the marker.

## Alternatives considered

- **Two listings** (`cohort-agent`, `cohort-agent-labc`) instead of two versions. Cleaner for the
  catalog, but the storyboard's point is "same application, one line changed"; a version of the
  same listing says that. Rejected.
- **Publishing the Lab C version to the public catalog** as a labelled demo. A public listing that
  disables a privacy control is a bad artefact even labelled. Stand only. Rejected.
- **Per-role parameters rendered into manifests** (`role: clinic`). Every role would attest
  differently and "approved digest" would mean "approved role deployment". Rejected; Secret
  instead.
- **Monolithic image.** One digest to talk about, but the gate's small surface and the MCP
  server's isolation are easier to review as separate images. Rejected.
- **cosign signatures on images.** Useful, not needed for the claims the video makes (the digest
  is in Deployment Evidence). Optional in stage 4.

## Consequences

- `expectedDigest` can only be filled after two deployments on the stand (stage 4).
- Q5: the stand must accept a listing version seeded from outside the catalog repository, or the
  Lab C version needs a semver the marketplace accepts.
- The catalog PR is the application's public debut in the marketplace and follows the catalog's
  own CI.
- The diff between `v<semver>` and `v<semver>-labc.1` is one line and is what appears on screen.
