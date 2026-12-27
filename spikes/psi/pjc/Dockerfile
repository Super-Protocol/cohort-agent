# Google private-join-and-compute (private intersection-SUM), Bazel/bzlmod build.
# Upstream has no releases or tags, so this pins an exact commit.
#
# NOT master: master is broken. Commit 62a448d (2026-12-17) added
# ABSL_UNSAFE_BUFFERS_BEGIN/END to data_util.cc without bumping the
# abseil-cpp version MODULE.bazel pins (20250814.0), which does not define
# those macros, so every commit from 62a448d to HEAD fails to compile with
# "'ABSL_UNSAFE_BUFFERS_BEGIN' does not name a type".
# 1727ca6 (2026-12-12) is the last commit that builds.
FROM ubuntu:24.04@sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a AS build

ARG PJC_COMMIT=1727ca6384186876cb4a9a7f6676ad70bda49eaf

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential clang cmake git curl zip unzip tar pkg-config \
      ca-certificates python3 python3-dev openjdk-21-jdk-headless \
 && rm -rf /var/lib/apt/lists/*

# bazelisk reads .bazelversion (8.0.1) from the checkout
RUN curl -fsSL -o /usr/local/bin/bazelisk \
      https://github.com/bazelbuild/bazelisk/releases/download/v1.27.0/bazelisk-linux-amd64 \
 && chmod +x /usr/local/bin/bazelisk && ln -s /usr/local/bin/bazelisk /usr/local/bin/bazel

WORKDIR /src
RUN git clone https://github.com/google/private-join-and-compute.git . \
 && git checkout $PJC_COMMIT

ARG BAZEL_JOBS=6
RUN bazel build --jobs=${BAZEL_JOBS} //private_join_and_compute:all \
 && mkdir -p /out && cp -L bazel-bin/private_join_and_compute/server \
      bazel-bin/private_join_and_compute/client \
      bazel-bin/private_join_and_compute/generate_dummy_data /out/

FROM ubuntu:24.04@sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates stunnel4 python3 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/ /usr/local/bin/
WORKDIR /work
