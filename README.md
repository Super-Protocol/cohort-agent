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

## Documents

- `docs/architecture.md` — the architecture design document.
- `docs/adr/` — one architecture decision record per decision.

## Packages

| Package | What it is |
|---|---|
| [`packages/schemas`](packages/schemas) | the JSON Schemas of every message that crosses a boundary, and the A2A DataPart discipline |
| [`packages/egress`](packages/egress) | the egress gateway: k-threshold, rounding, range-only shares, request basis — the only path from `node` to the network |
| [`packages/receipts`](packages/receipts) | signed OpenTelemetry spans, the append-only receipt store and the session bundle |

## Working in this repository

```sh
pnpm install
pnpm lint         # Biome
pnpm typecheck    # tsc over the packages and their tests
pnpm test         # vitest
```

Node 22 (`.nvmrc`), TypeScript strict, ESM, pnpm workspaces.

## Status

Stage 2 (implementation) of SUP-1237.
