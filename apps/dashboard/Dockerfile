# syntax=docker/dockerfile:1.19@sha256:b6afd42430b15f2d2a4c5a02b919e98a525b785b1aaff16747d2f623364e39b6
#
# Image for the `dashboard` container of a Cohort Agent node (ADR-007, SUP-1249).
#
# Build context is the repository root:
#   docker buildx build -f apps/dashboard/Dockerfile .
#
# The dashboard is read-only: it reads its own node over localhost, its own gate
# for the inbound half of the verdicts, and the public status pages of the other
# organizations on the board. It writes nothing and stores nothing, so there is
# no volume and no state to carry between restarts.
#
# Base images are pinned by digest and the build stage runs with
# `--network=none`, so the only network access during a build is the npm
# registry and the base-image registry, both in the `fetch` stage.

ARG NODE_IMAGE=node:22.23.2-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9
ARG PNPM_VERSION=11.24.0+sha512.bd27e345e976dcb0be0b7a1228217b049a817e21b1f355c90dbe7dc46671895a8bc1e6d06c24554505ea93ea0b45f489a27ec1bfbc8de6a9659fca0f16fa0000
ARG APP=@cohort-agent/dashboard

# ---------------------------------------------------------------- fetch stage
FROM ${NODE_IMAGE} AS fetch
ARG PNPM_VERSION
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /src
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

# ---------------------------------------------------------------- build stage
FROM fetch AS build
ARG APP
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN --network=none pnpm install --offline --frozen-lockfile
RUN --network=none pnpm nx run ${APP}:build

# -------------------------------------------------------------- runtime stage
#
# `next build` with `output: 'standalone'` writes a server and exactly the files
# it traced as reachable. Nothing is installed here, so the image holds no
# package manager and no build tool.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /src/apps/dashboard/.next/standalone ./
COPY --from=build /src/apps/dashboard/.next/static ./apps/dashboard/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/dashboard/server.js"]
