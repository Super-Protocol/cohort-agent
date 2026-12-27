# syntax=docker/dockerfile:1.19
#
# Image for the `records-mcp` container of a Cohort Agent node (ADR-007).
#
# Build context is the repository root:
#   docker buildx build -f apps/records-mcp/Dockerfile .
#
# Base images are pinned by digest and the build stage runs with
# `--network=none`, so the only network access during a build is the npm
# registry and the base-image registry, both in the `fetch` stage.

ARG NODE_IMAGE=node:22.23.2-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9
ARG PNPM_VERSION=11.24.0
ARG APP=@cohort-agent/records-mcp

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
RUN --network=none pnpm install --offline --frozen-lockfile
RUN --network=none pnpm nx run ${APP}:build
RUN --network=none pnpm --filter ${APP} --prod --offline --config.inject-workspace-packages=true deploy /out

# -------------------------------------------------------------- runtime stage
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
USER node
CMD ["node", "dist/main.js"]
