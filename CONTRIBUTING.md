# Contributing

## Conventions

- **English only**, everywhere: code, comments, commit messages, pull requests,
  issues, documentation, fixtures and test names.
- **No tool attribution.** A commit, a pull request and a review comment record
  the people who worked on the change. No `Co-Authored-By:` naming a model or an
  agent, no "generated with" line, no robot emoji. `Co-authored-by:` is for a
  human who worked on the change (ADR-007 item 2).
- **Trunk is `main`.** There is no `develop` in this repository: it is a single
  product with one release line. Branches are `feature/SUP-<n>-<short-desc>`
  (`bugfix/` for a Bug), merged by the CTO with a squash merge. Release tags are
  `v<semver>`.
- Never bypass the git hooks (`--no-verify`) and never force-push `main`.

## Layout

```
apps/        node, gate, records-mcp, dashboard, verify
packages/    peer-attestation, boundary, egress, passport, receipts, psi, schemas,
             vendor/swarm-attestation
policies/    one signed Cedar policy set per organization
data/        synthetic notes and candidate tables, marked as synthetic
listing/     the marketplace listing, the Helm chart, the Lab C version
docs/        architecture.md and one ADR per decision
```

A package owns its own tests. `pnpm nx run-many -t test` is the whole suite; CI
runs lint, typecheck, build, test and an image build for every app.

## Working on it

```bash
corepack enable                  # pnpm comes from the packageManager field
pnpm install --frozen-lockfile
pnpm lint                        # biome check
pnpm typecheck                   # tsc -b per project
pnpm build                       # tsc -b per project, dependency order from Nx
pnpm test                        # vitest per project
```

Node 22 LTS (`.nvmrc`), TypeScript strict, ESM. Relative imports carry the `.js`
extension, which is what `module: nodenext` requires of an ESM package.

An image builds from the repository root:

```bash
docker buildx build -f apps/gate/Dockerfile --provenance=false --sbom=false -t cohort-agent/gate:dev .
```

`--provenance=false --sbom=false` are not cosmetic: with the defaults the push is
an index with attestation manifests, and the digest the build prints is then not
the digest a listing declares and a cloud resolves (ADR-007 item 4). CI sets
them for every push.

## Honesty rule

Nothing in this repository may claim a check it does not perform. A verification
step that is not implemented yet fails or reports that it is missing; it never
returns a pass. The whole point of the application is that a sceptic can check
the claims, so a stub that looks like a verdict is a defect of the first order.
