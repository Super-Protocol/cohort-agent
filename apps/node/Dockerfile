# syntax=docker/dockerfile:1.19@sha256:b6afd42430b15f2d2a4c5a02b919e98a525b785b1aaff16747d2f623364e39b6
#
# Image for the `node` container of a Cohort Agent node (ADR-007).
#
# Build context is the repository root:
#   docker buildx build -f apps/node/Dockerfile .
#
# Base images are pinned by digest and the build stage runs with
# `--network=none`, so the only network access during a build is the npm
# registry and the base-image registry, both in the `fetch` stage.

ARG NODE_IMAGE=node:22.23.2-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9
ARG PNPM_VERSION=11.24.0+sha512.bd27e345e976dcb0be0b7a1228217b049a817e21b1f355c90dbe7dc46671895a8bc1e6d06c24554505ea93ea0b45f489a27ec1bfbc8de6a9659fca0f16fa0000
ARG APP=@cohort-agent/node

# ---------------------------------------------------------------- fetch stage
FROM ${NODE_IMAGE} AS fetch
ARG PNPM_VERSION
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /src
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
# Only the lockfile and the workspace definition: the package store this
# produces is a pure function of the lockfile, so source edits do not refetch.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

# ---------------------------------------------------------------- build stage
FROM fetch AS build
ARG APP
COPY . .
# `--trust-lockfile` on the two offline steps: pnpm's supply-chain verification
# re-applies `minimumReleaseAge` and the trust policy to every lockfile entry by
# reading the registry metadata mirror, which a `--network=none` stage cannot
# reach for an entry the fetch stage did not need metadata for. The lockfile is
# the trusted base here — it was verified with the registry by the `pnpm fetch`
# above and by CI's own `pnpm install` — so the check is skipped, not weakened.
RUN --network=none pnpm install --offline --frozen-lockfile --trust-lockfile
RUN --network=none pnpm nx run ${APP}:build
RUN --network=none pnpm --filter ${APP} --prod --offline --trust-lockfile --config.inject-workspace-packages=true deploy /out

# -------------------------------------------------------------- runtime stage
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./

# The corpus, for the same reason `records-mcp` carries it: in the image, so the deployment digest
# covers the data as well as the code, and every file under it carries a `SYNTHETIC DATA` header
# (ADR-007 item 8). `node` reads a different half of it than MCP does — a laboratory's dataset is a
# set of pseudonymous identifiers, which the PSI party reads and MCP is inert for (SUP-1246), while
# the Clinic's notes `node` reaches only through MCP and never off this path. Both containers carry
# the whole corpus so that both attest the same data and the chart can give them the same pointer.
COPY data/synthetic ./data/synthetic
USER node
CMD ["node", "dist/main.js"]
