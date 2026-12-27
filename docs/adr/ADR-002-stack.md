# ADR-002: Stack

Status: accepted after review (SUP-1238). Date: 2026-12-27.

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
  `@swarm-cloud/swarm-attestation` (vendored from swarm-cloud `6a10571e` until published as
  `@super-protocol/swarm-attestation`, SUP-1259 — the `@swarm-cloud` npm scope is not ours);
  `undici` `Agent` for the pinned channel;
  `@super-protocol/attestation-wasm` 0.3.0 and `attestation-common` 0.3.1 for the root quote
  (corrected from 0.1.1 in SUP-1242: 0.1.1 predates the SEV-SNP glue and the Azure MAA options the
  Chrome extension's checks pass, and 0.3.0/0.3.1 is what that extension depends on);
  `@cedar-policy/cedar-wasm` 4.16.0; `@openmined/psi.js` 2.0.6 with `DataStructure::Raw` in
  cardinality mode (measured in SUP-1239, architecture 5.4);
  `jose` 6.x and `@peculiar/x509` for JWS, JWT and certificates; `@opentelemetry/api` 1.10 and
  `@opentelemetry/sdk-node` 0.303; `@a2a-js/sdk` 1.3; `@modelcontextprotocol/sdk` 1.32.
- **Model**: the Confidential Router's OpenAI-compatible `/v1` (production model
  `qwen/qwen3-coder-next`), reached through the same pinned-channel check as any peer.
- **Vendoring rule**: `packages/vendor/swarm-attestation` carries `VENDOR_SOURCE.json`
  `{repo, commit, path}` and a CI job that fails when the copy differs from upstream at that
  commit, and skips with a visible notice when no token to read the INTERNAL upstream is
  available (fork PRs). It is replaced by the npm dependency the day the package is published,
  in one PR. The verifier library is released under Apache-2.0 as
  `@super-protocol/swarm-attestation` (SUP-1260, 2026-12-27; publishing is SUP-1259); the
  vendored copy is acceptable until that package is on npm.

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
- `@super-protocol/attestation-wasm` and `@super-protocol/attestation-common` are licensed
  under the Business Source License 1.1 (their `package.json` says `BSL-1.0`, which is the
  Boost license; the label is wrong and is fixed in SUP-1263). BUSL allows non-production use
  only, so they are confined to the `pin-root` tool and `verify` (SUP-1260): verifying a
  published recording is non-production use. The `gate`, `node`, `records-mcp` and
  `dashboard` images must not depend on them, so the application itself is usable in
  production under Apache-2.0.
- The PSI package must be swappable without touching `node` — the WebAssembly binding ships;
  a native binding is the follow-up SUP-1239 left open; it exposes one interface (`PsiParty`)
  and nothing from the library leaks out.
- Every runtime dependency appears in the image SBOM by exact version (ADR-007).
