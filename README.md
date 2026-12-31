# Cohort Agent

A reference application for cross-organization AI-agent collaboration on Super
Swarm. Each organization deploys its own node into its own confidential cloud.
Two nodes that have never met attest each other, agree a boundary their privacy
officers authorized, and exchange a typed result — or refuse, by name and by
reason, before a single record reaches the peer.

Each organization **operates** its own node, too. An officer signs in to the
console through the organization's own identity provider, changes the boundary in
plain language and applies it; the node signs the new policy set with a key held
inside the enclave, on that authorized request, and records the change as a
published receipt. Peers see the new meaning hash at their next handshake and no
earlier. Nothing in the browser holds a key, and nothing on any screen is a claim
the node did not sign or record.

Apache-2.0. See [`LICENSE`](LICENSE).

This page describes `main` at `7e5dd0a` and the session recorded on 2026-12-28
under [`recordings/2026-12-28/`](recordings/2026-12-28/README.md). The newest
marketplace listing version measured and declared in
[`listing/`](listing/README.md) is `0.1.8`.

## The case

Clinical cohort feasibility. A pharmaceutical sponsor wants to know whether a
trial can recruit: how many patients match its criteria, and in which
laboratories. The clinic holds the notes. The laboratories hold the assay
results. No party may hand over records, and no party may learn the others'
patient identifiers — including the sponsor, whose question is itself
commercially sensitive.

Five organizations run the same application: a sponsor, a clinic and three
laboratories. The sponsor asks, the clinic reasons over its own notes inside its
own perimeter, and the clinic then puts the same proposal to each laboratory. One
run yields all three outcomes and one result.

The data is synthetic and labelled as such throughout
([`data/synthetic/README.md`](data/synthetic/README.md)).

## The three outcomes

A session ends in exactly one of three outcomes, and each is explainable from the
receipts alone.

| Outcome | Decided by | What the peer got |
| --- | --- | --- |
| `ADMITTED` | Evidence valid, digest approved, passport chain verifies, both Cedar engines permit the same canonical request | A session scoped to the passport it presented |
| `DECLINED` | Both sides attested, and Cedar on at least one side yields no permit for the proposal or for the one counter-proposal | The exchange request, no data |
| `BLOCKED` | Evidence invalid, digest not approved, or a passport chain this node will not accept — forged, widened, expired or unbound | Handshake metadata only — no application bytes after the verdict |

A fourth result, `ERROR`, covers a failed pre-check or a failed engine. It is
never rendered as a boundary decision: a configuration bug must not look like a
privacy decision
([ADR-003](docs/adr/ADR-003-boundary-model.md) item 4).

## The standards, and where each lives

Each row is a directory you can read, not a claim about an architecture.

| Standard | In the code | What it does here |
| --- | --- | --- |
| Deployment Evidence, peer attestation | [`packages/peer-attestation`](packages/peer-attestation/README.md) | Pins the channel to the TLS leaf, appraises the peer's evidence with `@super-protocol/swarm-attestation` 0.1.0, holds its digest against the approved list, and checks the identity document |
| Cedar, with OpenID AuthZEN request shapes | [`packages/boundary`](packages/boundary) | Evaluates the boundary with `@cedar-policy/cedar-wasm` 4.16.0 against the officer-signed policy set; the `Cohort` schema is [`packages/boundary/schema.cedarschema`](packages/boundary/schema.cedarschema) |
| SPIFFE identity, scope-narrowing delegation | [`packages/passport`](packages/passport/README.md) | Issues and verifies the task-bound passport whose scope can only narrow along a chain |
| Private set intersection | [`packages/psi`](packages/psi/README.md) | ECDH-PSI over `@openmined/psi.js` 2.0.6, cardinality only, a fresh key per session |
| A2A typed messages | [`packages/schemas`](packages/schemas/README.md), [`packages/egress`](packages/egress/README.md) | The four JSON Schemas the Agent Card advertises, and the nine-rule gateway every outbound message passes |
| Model Context Protocol | [`apps/records-mcp`](apps/records-mcp) | Serves the organization's own records to its own agent over `@modelcontextprotocol/sdk` 1.32.3, inside the perimeter |
| OpenTelemetry receipts | [`packages/receipts`](packages/receipts/README.md), [`apps/verify`](apps/verify) | Signs each span with the node's receipt key, and replays the whole bundle offline |
| OAuth 2.1, OpenID Connect | [`apps/node/src/auth`](apps/node/src/auth), [`apps/dashboard`](apps/dashboard/README.md) | Authorization Code with PKCE `S256` in the dashboard container; the node validates the access token on every console write and reads the role from the claim the signed pack points at |
| NeMo Guardrails | [`apps/guardrails`](apps/guardrails/README.md) | Runs the input and output rails the officer signed, in a Python sidecar that reaches a model only through the node's loopback relay |

The two attestation packages under the Business Source License are confined to
`apps/verify` — `policy pin-root` and `verify` — and are never imported by a
runtime image ([ADR-002](docs/adr/ADR-002-stack.md)).

## Checking that those are the libraries, not a slide

Every image the `Images` workflow pushes carries a software bill of materials:
`syft` in SPDX JSON, attached to the image with
`oras attach --artifact-type application/spdx+json`, and uploaded as an asset of
the release the tag drafts. The workflow fails if `oras discover` cannot find it
again, so an image without its SBOM is not a state this repository publishes.

The SBOM is a **referrer** of the image rather than a layer of it: it has a
manifest and a digest of its own, and the image's digest — the one the listing
declares and the evidence names — is unchanged by attaching it. So reading it is
two steps, and pulling the image itself is not one of them.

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

Two things in an SBOM here look like discrepancies and are not. A package
appears several times at different versions, because pnpm gives each dependent
the version it asked for and `syft` reports what is on disk; read an entry as
`this version is present` rather than as `this is the version used`. And
`@cohort-agent/*` entries carry version `0.0.0`, because the workspace packages
are never published; which revision they are is the image's own `:main-<sha>`
tag, and the digest beneath it.

What an SBOM cannot tell you is that the image a *deployment* runs is this
image. That is the Deployment Evidence's job: it names the digest, and the
digest is what the listing declares and what a peer's gate compares against the
list its privacy officer approved.

## Layout

```text
apps/        node, gate, records-mcp, guardrails, dashboard, verify
packages/    peer-attestation, boundary, egress, passport, receipts, psi, schemas
policies/    one signed Cedar policy set and organization pack per organization
data/        synthetic notes and laboratory identifier sets, marked as synthetic
listing/     the marketplace listing, the Helm chart, the Lab C version
recordings/  published sessions, each with the anchor packs it verifies against
docs/        the architecture document, the ADRs and the guides below
spikes/      the stage-1 spikes, kept for the record
```

## What to read next

- **[Verify a session yourself](docs/verify-a-session.md)** — re-check the
  published recording offline, from a clone and nothing else. Three commands.
- **[Deploy your own organization](docs/deploy-your-organization.md)** — what a
  deployment supplies, in what order, and what moves its evidence digest.
- **[Operate your organization](docs/operate-your-organization.md)** — sign in,
  change the boundary and apply it, bind a dataset, move the agent settings,
  rotate the signing key.
- **[Identity and authorization](docs/identity-and-authorization.md)** — who signs
  what, what a change receipt records, and what `verify` proves about an
  authorization.
- **[Write your own policy bundle](docs/write-a-policy-bundle.md)** — the Cedar
  policy set and the organization pack a privacy officer signs.
- **[The product surface contract](docs/product-surface-contract.md)** — what a
  node serves its own console and Session Room, and why no sentence is in any of
  it.
- **[FAQ](docs/faq.md)** — why Cedar; who signs what now that a console can change
  the boundary; why a private set intersection when both sides already run in a
  TEE; what "compatible with the WIMSE draft" means; what the receipts prove and
  what they do not.

Design background, which none of the guides repeat:
[`docs/architecture.md`](docs/architecture.md),
[`docs/local-agent.md`](docs/local-agent.md) and one ADR per decision under
[`docs/adr/`](docs/adr/README.md).

## Build

Node 22 LTS, pnpm workspaces with Nx, TypeScript strict, ESM, Biome, vitest.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

[`CONTRIBUTING.md`](CONTRIBUTING.md) has the conventions, the branch and review
rules, and the image build.
