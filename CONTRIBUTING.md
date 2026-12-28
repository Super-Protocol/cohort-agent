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
packages/    peer-attestation, boundary, egress, passport, receipts, psi, schemas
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
listing/tests/run.sh             # helm lint, golden renders, the listing invariants
```

Node 22 LTS (`.nvmrc`), TypeScript strict, ESM. Relative imports carry the `.js`
extension, which is what `module: nodenext` requires of an ESM package.

Three things about the tooling are worth knowing before they bite:

- The NestJS projects transform their tests with **SWC**, not esbuild
  (`apps/*/vitest.config.mts`). NestJS resolves a constructor dependency from the
  `design:paramtypes` metadata TypeScript emits for a decorated class, and
  esbuild does not emit it — a controller would be constructed with `undefined`
  for every injected service, and the failure reads as a bug in the service. The
  services also name every dependency with `@Inject`, so the container does not
  depend on the transform alone.
- `policies/` is excluded from Biome. Those files are covered by a privacy
  officer's signature over a manifest of file digests, so a formatter rewriting
  one would invalidate a human signature as a side effect of a lint run.
  `policies/README.md` has the signing tool and the regeneration script.
- Every hash in this repository is written `sha256/<base64url>`, the framing the
  platform's evidence bundle uses, and is taken over the RFC 8785 canonical form
  by one canonicaliser (`jcs` in `@cohort-agent/peer-attestation`). Two spellings
  of one digest is two answers to one question.

An image builds from the repository root:

```bash
docker buildx build -f apps/gate/Dockerfile --provenance=false --sbom=false -t cohort-agent/gate:dev .
```

`--provenance=false --sbom=false` are not cosmetic: with the defaults the push is
an index with attestation manifests, and the digest the build prints is then not
the digest a listing declares and a cloud resolves (ADR-007 item 4). CI sets
them for every push, and attests the pushed manifest separately with
`actions/attest-build-provenance` — a referrer of that manifest, so the digest
stays the one the build printed.

## Who owns what

Stage 2 is three issues over one workspace, and the boundaries matter:

| Area | Issue |
|---|---|
| `packages/peer-attestation`, `apps/gate`, `apps/verify/pin-root` | SUP-1242 |
| `packages/egress`, `packages/receipts`, the A2A message schemas in `packages/schemas/a2a` | SUP-1244 |
| `packages/boundary`, `apps/node`, the handshake and boundary documents in `packages/schemas`, `policies/` | SUP-1243 |

A seam between two of them is a port, not a second implementation: the handshake
consumes the attestation verdict, the receipt vocabulary and the identity
document builder rather than re-deriving any of them.

## Policies

`policies/<org>/` holds one organization's signed Cedar policy set and its
organization pack. Load or re-sign one with:

```bash
node packages/boundary/dist/cli/main.js check policies/clinic --pack policies/clinic/pack.json
```

The engine refuses a policy set whose officer signature does not verify, whose
file manifest does not describe the files on disk, or whose approved meaning hash
is not the meaning of the policies it loaded. A node refuses to start in any of
those cases: a policy set that cannot be verified is not a weaker boundary, it is
no boundary. `loadPolicySet` cannot produce one an engine accepts — only
`verifyPolicySet` can, which is the signature check.

## Honesty rule

Nothing in this repository may claim a check it does not perform. A verification
step that is not implemented yet fails or reports that it is missing; it never
returns a pass. The whole point of the application is that a sceptic can check
the claims, so a stub that looks like a verdict is a defect of the first order.
