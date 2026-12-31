# Architecture decision records

| ADR | Decision |
|---|---|
| [ADR-001](ADR-001-trust-model-and-peer-attestation.md) | Trust model and peer attestation in both directions |
| [ADR-002](ADR-002-stack.md) | Stack |
| [ADR-003](ADR-003-boundary-model.md) | Boundary model: Cedar schema, AuthZEN request, dual evaluation, policy signing |
| [ADR-004](ADR-004-a2a-messages-and-egress-gateway.md) | A2A message schemas, egress gateway, MCP boundary |
| [ADR-005](ADR-005-agent-passport.md) | Agent passport: SPIFFE identity, task-bound tokens, scope narrowing |
| [ADR-006](ADR-006-receipts.md) | Receipts: signed OpenTelemetry spans, evidence binding, bundle, verify |
| [ADR-007](ADR-007-repository-ci-images-listing.md) | Repository layout, CI, image build, SBOM, listing, Lab C version |
| [ADR-008](ADR-008-threat-model.md) | Threat model walk-through of the storyboard |
| [ADR-009](ADR-009-dashboard-on-live-node-state.md) | Demo dashboard on live node state: two documents per node, every attestation claim a peer's verification |
| [ADR-010](ADR-010-operator-console-auth-and-applied-boundary.md) | Operator console: OIDC identity and roles (Keycloak in every deployment), an organization key held inside the workload, applied changes with archived authorizations, durable state and export |

Each record has Context, Decision, Alternatives considered, Consequences. The overview and the
open-questions table are in [`../architecture.md`](../architecture.md).
