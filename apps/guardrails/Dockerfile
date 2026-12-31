# syntax=docker/dockerfile:1.19@sha256:b6afd42430b15f2d2a4c5a02b919e98a525b785b1aaff16747d2f623364e39b6
#
# Image for the `guardrails` container of a Cohort Agent node (ADR-007, ADR-010 §8).
#
# Build context is the repository root:
#   docker buildx build -f apps/guardrails/Dockerfile .
#
# The one Python image in this application. It carries NeMo Guardrails, its
# dependencies pinned by hash in `requirements.txt`, and the provider that points
# the library's model at the node's loopback relay — and nothing else: no rails
# configuration (that comes from the signed pack at run time), no corpus, no key.
#
# Base image pinned by digest and the install step pinned by hash, for the same
# reason the Node images pin a lockfile: this container's content has to be a
# function of what this repository holds, or the listing's digest is a number
# about nothing.

ARG PYTHON_IMAGE=python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c

# ------------------------------------------------------------------ wheel stage
# The only stage with network access, and the only one pip runs an index query
# in. `--require-hashes` makes it refuse the whole file if a single artefact does
# not match its pin, which also makes `--no-deps` safe to leave off: a dependency
# the resolver added that is not in the file has no hash and fails the install.
FROM ${PYTHON_IMAGE} AS wheels
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1
WORKDIR /src
COPY apps/guardrails/requirements.txt ./
RUN python -m venv /venv \
 && /venv/bin/pip install --require-hashes --no-input -r requirements.txt

# ---------------------------------------------------------------- runtime stage
FROM ${PYTHON_IMAGE} AS runtime
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH=/venv/bin:$PATH \
    # NeMo Guardrails reports adoption events and a heartbeat to
    # `events.telemetry.data.nvidia.com` unless opted out
    # (`nemoguardrails/telemetry.py`). A container inside a confidential
    # perimeter reports nothing anywhere. Both documented opt-outs are set, here
    # as well as in `main.py`, so that a container started by hand is as quiet as
    # one the chart starts.
    NEMO_GUARDRAILS_NO_USAGE_STATS=1 \
    DO_NOT_TRACK=1 \
    # Nothing in the shipped configuration needs an embedding model, and a
    # download at start-up would be this container reaching the network on the
    # one path it must not. Offline, so a configuration that asks for one fails
    # loudly at load instead of quietly trying.
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1
WORKDIR /app
COPY --from=wheels /venv /venv
COPY apps/guardrails/src/cohort_guardrails ./cohort_guardrails
USER 1000:1000
CMD ["python", "-m", "cohort_guardrails.main"]
