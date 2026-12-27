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
