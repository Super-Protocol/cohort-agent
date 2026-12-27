# APSI v2.0.0 (Microsoft) — build from source, vcpkg manifest mode.
# Base image pinned by digest: the image hash is part of Deployment Evidence.
FROM ubuntu:24.04@sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a AS build

ARG APSI_REF=v2.0.0
# vcpkg commit named as builtin-baseline by APSI v2.0.0 vcpkg.json
ARG VCPKG_COMMIT=857036234d15fbed8f30fed66e898d7725446c0c

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build git curl zip unzip tar pkg-config \
      ca-certificates python3 linux-libc-dev \
 && rm -rf /var/lib/apt/lists/*

ENV VCPKG_ROOT=/opt/vcpkg
ENV VCPKG_FORCE_SYSTEM_BINARIES=1
RUN git clone https://github.com/microsoft/vcpkg.git $VCPKG_ROOT \
 && git -C $VCPKG_ROOT checkout $VCPKG_COMMIT \
 && $VCPKG_ROOT/bootstrap-vcpkg.sh -disableMetrics

WORKDIR /src
RUN git clone --depth 1 --branch $APSI_REF https://github.com/microsoft/APSI.git .
RUN cmake --preset linux-release -DAPSI_BUILD_TESTS=OFF \
 && cmake --build --preset linux-release -j"$(nproc)"

FROM ubuntu:24.04@sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates stunnel4 python3 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/out/build/linux-release/bin/ /usr/local/bin/
COPY --from=build /src/parameters/ /opt/apsi-params/
WORKDIR /work
