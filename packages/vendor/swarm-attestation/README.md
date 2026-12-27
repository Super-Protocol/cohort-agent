# Vendored `@swarm-cloud/swarm-attestation`

The Deployment Evidence verifier the application reuses from the platform
(ADR-001, ADR-002). It is vendored rather than depended on because the upstream
package is `private: true` inside an INTERNAL monorepo; `VENDOR_SOURCE.json`
records the upstream repository, path and commit, and
`.github/workflows/vendor-check.yml` fails a pull request whose copy drifts from
that commit.

The copy itself is added by SUP-1242 together with `packages/peer-attestation`,
which is its only consumer. The day `@super-protocol/swarm-attestation` is on npm
(SUP-1259) this directory is deleted and the dependency replaces it, in one pull
request.

**Do not edit the files under `src/` here.** A fix belongs upstream; this copy
only mirrors it.

## What this copy ships

`src/` is byte-identical to upstream, test fixtures included: the evidence
bundles `packages/peer-attestation` verifies in its own tests are built with
upstream's `buildPki` / `buildBundle`, so a change in what the platform produces
shows up here as a failing test rather than as a stale hand-written fixture. The
fixtures reach consumers through the `./fixtures` export, which is why
`@peculiar/webcrypto` — a fixtures-only dependency, used for the secp256k1
support Node's own Web Crypto lacks — is a dependency of this package.

`tsconfig.spec.json` turns `noUncheckedIndexedAccess` off for this directory
alone: the workspace compiles with it on, upstream does not, and one upstream
test indexes an array without a guard. Relaxing the flag here keeps the copy
byte-identical, which is the point of the check.

Only `package.json`, the three `tsconfig` files and `vitest.config.mts` are
ours: upstream's are part of the swarm-cloud Nx graph and resolve a `dist/`
build this repository does not produce. `vendor-check.yml` compares `src/`
alone, so adding them does not make the check lie.
