# ADR-002: Stack

Status: proposed (SUP-1238). Date: 2026-12-27.

## Context

The application must reuse `@swarm-cloud/swarm-attestation` (TypeScript), run every named
standard as a real library inside the attested image, and be maintainable by the same team that
maintains swarm-cloud. The library is `private: true` and not published anywhere.

## Decision

- **Runtime and language**: Node 22 LTS, TypeScript strict, ESM.
- **Services**: NestJS (the swarm-cloud major, 11.x; move to 12 only if a spike needs it) for
  `gate`, `node`, `records-mcp`. Next.js 15 for the `dashboard`. The `verify` CLI is plain Node with
  no DI container.
- **Tooling**: pnpm workspaces, Nx, Biome, vitest — the swarm-cloud conventions, including the
  pre-commit checks in the team workflow.
- **Libraries** (pinned at design time; the lockfile is authoritative):
  `@swarm-cloud/swarm-attestation` (vendored from swarm-cloud `6a10571e` until published);
  `@super-protocol/attestation-wasm` 0.1.1 and `attestation-common` 0.1.1 for the root quote;
  `@cedar-policy/cedar-wasm` 4.16.0; `@openmined/psi.js` 2.0.6 as the default pending SUP-1239;
  `jose` 6.x and `@peculiar/x509` for JWS, JWT and certificates; `@opentelemetry/api` 1.10 and
  `@opentelemetry/sdk-node` 0.303; `@a2a-js/sdk` 1.3; `@modelcontextprotocol/sdk` 1.32.
- **Model**: the Confidential Router's OpenAI-compatible `/v1` (production model
  `qwen/qwen3-coder-next`), reached through the same pinned-channel check as any peer.
- **Vendoring rule**: `packages/vendor/swarm-attestation` carries `VENDOR_SOURCE.json`
  `{repo, commit, path}` and a CI job that fails when the copy differs from upstream at that
  commit. It is replaced by the npm dependency the day the package is published, in one PR.

## Alternatives considered

- **Rust or Go for the node.** Cedar and PSI have first-class Rust/C++ APIs, but the platform
  verifier is TypeScript and porting it would mean maintaining a second verifier — the opposite
  of "reuse the platform". Rejected.
- **Python for the agent.** Natural for the LLM part, but it would split the codebase for one
  component that is a few hundred lines of tool-calling over an OpenAI-compatible API. Rejected.
- **Cedar through the Cedar Agent HTTP service instead of WASM.** An extra process, an extra image,
  and the decision would cross a socket. WASM in-process keeps the decision deterministic and
  measurable (SUP-1240 measures cold start and latency). Rejected.
- **Git dependency on the swarm-cloud monorepo** instead of vendoring. The library is an Nx
  project with peer dependencies and a workspace-level build; a `git+https` dependency would
  have to build the monorepo. Rejected in favour of a checked vendored copy with a recorded commit.
- **Turborepo instead of Nx.** Lighter, but the team's recipes, lint and affected-project tooling
  are Nx. Rejected.

## Consequences

- The Developer works in a familiar layout; CI recipes port from swarm-cloud.
- `@super-protocol/attestation-wasm` is BSL-1.0; its place in an open reference application is a
  CEO call (Q3). It can be confined to the `pin-root` tool and `verify` if needed.
- The PSI package must be swappable after SUP-1239 without touching `node`; it exposes one
  interface (`PsiParty`) and nothing from the library leaks out.
- Every runtime dependency appears in the image SBOM by exact version (ADR-007).
