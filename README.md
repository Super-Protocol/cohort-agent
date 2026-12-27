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
data/        synthetic notes and candidate tables, marked as synthetic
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

## Documents

- `docs/architecture.md` — the architecture design document.
- `docs/adr/` — one architecture decision record per decision.

## Status

Stage 2 of SUP-1237 is done: the workspace, peer attestation and the inbound gate (SUP-1242),
the egress gateway and signed receipts (SUP-1244), and the Cedar boundary engine and the
handshake (SUP-1243).

Stage 3 is under way: the agent passport — SPIFFE workload identity and scope-narrowing
delegation (SUP-1247, `packages/passport`) — and the demo dashboard on live node state
(SUP-1249), where a node publishes a public status its gate serves and a session document its
own screen reads, and `apps/dashboard/e2e` drives five real nodes through the storyboard's three
outcomes and records it. The MCP server over synthetic notes, PSI, the `verify` CLI over a
receipt bundle and the marketplace listing are the rest of stages 3 and 4; each directory carries
a README naming the issue that fills it.
