# Cohort Agent

Reference application for cross-organization AI-agent collaboration on Super Swarm.

Licensed under the Apache License 2.0 (see `LICENSE`). The repository is private until stage 4
of SUP-1237 and goes public together with its container images (decision SUP-1260,
2026-12-27).

## What it is

One application, deployed by each organization into its own Swarm cloud, that lets
autonomous agents of independent organizations collaborate inside human-defined,
cryptographically enforced boundaries. The showcase case is clinical cohort feasibility
between a pharmaceutical company, a clinic and three laboratories.

The platform (Super Swarm) provides hardware attestation, Deployment Evidence and the
marketplace. The application provides peer attestation in both directions, declarative
boundaries in Cedar with OpenID AuthZEN request shapes, a deterministic egress gateway for
typed A2A messages, a task-bound agent passport, Private Set Intersection, a local agent
over unstructured notes through MCP, and signed OpenTelemetry receipts with a `verify` CLI.

## The three outcomes

Two nodes that have never met establish a session, and the session ends in exactly one of
three outcomes, each of them explainable from the receipts alone:

| Outcome | Decided by | What the peer got |
|---|---|---|
| `ADMITTED` | Evidence valid, digest approved, the presented passport chain verifies, both Cedar engines permit the same canonical request | A session scoped to the passport it presented |
| `DECLINED` | Both sides attested, Cedar on at least one side yields no permit for the proposal and for the one counter-proposal | The exchange request, no data |
| `BLOCKED` | Evidence invalid, digest not approved, or a passport chain this node will not accept — forged, widened, expired or unbound | Handshake metadata only — no application bytes after the verdict |

A fourth result, `ERROR`, exists for a failed pre-check or a failed engine. It is never
rendered as a boundary decision: a configuration bug must not look like a privacy decision
(ADR-003 item 4).

## Layout

```
apps/        node, gate, records-mcp, dashboard, verify
packages/    peer-attestation, boundary, egress, passport, receipts, psi, schemas,
             vendor/swarm-attestation
policies/    one signed Cedar policy set per organization
data/        synthetic notes and laboratory identifier sets, marked as synthetic
listing/     the marketplace listing, the Helm chart, the Lab C version
docs/        architecture.md and one ADR per decision
spikes/      the stage-1 spikes, kept for the record
```

## Build

Node 22 LTS, pnpm workspaces with Nx, TypeScript strict, ESM, Biome, vitest.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

`CONTRIBUTING.md` has the conventions, the branch and review rules and the image build.

## The SBOM, and how to check a claim with it

Every image the `Images` workflow pushes carries a software bill of materials:
`syft` in SPDX JSON, attached to the image with
`oras attach --artifact-type application/spdx+json`, and uploaded as an asset of
the release the tag drafts. The workflow fails if `oras discover` cannot find it
again, so an image without its SBOM is not a state this repository publishes.

The SBOM is a **referrer** of the image rather than a layer of it: it has a
manifest and a digest of its own, and the image's digest — the one the listing
declares and the evidence names — is unchanged by attaching it. So reading it is
two steps, and pulling the image's own digest is not one of them.

```bash
repo=ghcr.io/super-protocol/cohort-agent/node
image=sha256:<the digest the listing declares>

# 1. What is attached to that image.
oras discover "$repo@$image" --format tree

# 2. The SBOM's own digest, then the SBOM.
sbom=$(oras discover "$repo@$image" \
         --artifact-type application/spdx+json --format json \
       | jq -r '.referrers[0].digest')
oras pull "$repo@$sbom" -o .        # writes sbom-<app>.spdx.json

# Or, off the release, with no registry access at all:
gh release download v<semver> -p 'sbom-*.spdx.json'
```

The point of it is one question: **the video names four standards — are they
the libraries in the image, or is this a slide?** The SBOM answers it by name
and version. Where to look:

| Claim | Entry in the SBOM | What it is |
|---|---|---|
| "The boundary is Cedar" | `@cedar-policy/cedar-wasm` | AWS's own Cedar engine, compiled to WebAssembly and evaluated in-process. Not a rule engine that resembles Cedar (ADR-003). |
| "The overlap is a private set intersection" | `@openmined/psi.js` | OpenMined's PSI, chosen over APSI and private-join-and-compute on measured numbers (ADR-002, SUP-1239). |
| "Every decision is an OpenTelemetry receipt" | `@opentelemetry/sdk-trace-base`, `@opentelemetry/api` | The OTel SDK itself; a receipt is a span this repository signs, not a log line shaped like one (ADR-006). |
| "Identity is SPIFFE, and the token chain is WIMSE-shaped" | `jose` | The SVIDs and task tokens are JWTs signed and verified with `jose`; the SPIFFE IDs and the narrowing are this repository's `packages/passport` (ADR-005). There is no SPIFFE runtime in the image — the node *is* the issuer for its own trust domain, which is its hostname. |

Two things that look like discrepancies and are not:

- **A package appears several times, at different versions.** pnpm gives each
  dependent the version it asked for, and `syft` reports what is on disk, so
  `@opentelemetry/core` legitimately shows up more than once. Read it as "this
  version is present", not as "this is the version used".
- **`@cohort-agent/*` entries have version `0.0.0`.** The workspace packages are
  never published, so they carry no version; which revision they are is the
  image's own `:main-<sha>` tag, and the digest beneath it.

What the SBOM cannot tell you is that the image a *deployment* runs is this
image. That is the Deployment Evidence's job: it names the digest, and the
digest is what the listing declares and what a peer's gate compares against the
list its privacy officer approved.

## Try the three outcomes

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm nx run @cohort-agent/node:test
```

`apps/node/src/__tests__/three-peers.e2e.spec.ts` stands five nodes up in one process — each a
real `gate` and a real `node` behind a TLS front — with the committed organization packs and
the committed, officer-signed policy sets, and the Clinic puts the same proposal to three
laboratories. The only fixture under them is the platform's Deployment Evidence, which is
signed by a cloud's PKI against a hardware quote and cannot be produced locally; the pinned
channel, the evidence and identity checks, the nonce, the ES256 handshake proof, both Cedar
engines and the receipts are the real thing.

## Try the local agent

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm nx run @cohort-agent/node:test -- --run src/__tests__/cohort-agent.e2e.spec.ts
```

Pharma asks, the Clinic reads its own 120 synthetic discharge notes through the real MCP server,
and the Clinic decides that biomarker X is not in those records and a laboratory is needed — the
hinge of the storyboard's second scene. The one stand-in is the model, because a test cannot
predict a language model's prose; the planning, the tool loop, the counting and the decision are
the real code, and `apps/node/src/agent/__tests__/live-router.spec.ts` runs the same agent
against the live Confidential Router when it is given an endpoint and a key.

## Documents

- `docs/architecture.md` — the architecture design document.
- `docs/local-agent.md` — the local agent: MCP, the model dependency, determinism, guardrails.
- `docs/adr/` — one architecture decision record per decision.

## Status

Stage 3 of SUP-1237. Done: the workspace, peer attestation and the inbound gate (SUP-1242), the
egress gateway and signed receipts (SUP-1244), the Cedar boundary engine and the handshake
(SUP-1243), the agent passport with scope-narrowing delegation (SUP-1247, `packages/passport`),
private set intersection between admitted nodes (SUP-1246, `packages/psi`), the first-cut Helm
chart (SUP-1269), the demo dashboard on live node state (SUP-1249), where a node publishes a
public status its gate serves and a session document its own screen reads, and the synthetic
corpus, the MCP server and the local agent over it (SUP-1248). The `verify` CLI over a receipt
bundle and the marketplace listing are the rest of stages 3 and 4; each directory carries a README
naming the issue that fills it.
