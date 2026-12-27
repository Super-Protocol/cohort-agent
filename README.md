# Cohort Agent

Reference application for cross-organization AI-agent collaboration on Super Swarm.

*Cohort Agent* is a working name. The final name, license and repository location are
pending a CEO decision (SUP-1237); until then this repository is private and carries no
license file.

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

## Status

Stage 1 (design and spikes) of SUP-1237. No code yet.
