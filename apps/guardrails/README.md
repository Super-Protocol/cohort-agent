# `guardrails` — NeMo Guardrails beside the node

The one Python container of this application (ADR-010 §8). It runs the input and
output rails the privacy officer signed, and it is the half of the Pod that holds
nothing: no key, no record, no channel to anything outside it.

```
node ──POST /v1/chat/completions──▶ guardrails      (127.0.0.1, no container port, no Service)
                                        │
                                        │ input rails
                                        │
 ◀──POST /internal/model/complete───────┘            the only address this container may call
node ──pinned channel──▶ Confidential Router         the only thing that reaches the Router
                                        │
                                        │ output rails
 ◀──the answer, with the rails that fired┘
```

## Why the model call stays in the node

NeMo Guardrails is Python and has no Node binding; a binding would be a stub that
pretends. So the library runs here and the call it makes goes back through the
node, which is where the API key, the pinned channel, the endpoint's evidence
check and the four sampling settings out of the signed pack live.
`cohort_guardrails.relay.CohortNodeRelay` implements the library's own `LLMModel`
protocol and has exactly one address, checked at construction to be `http` on
loopback.

The relay carries messages and nothing else. A rails configuration therefore
cannot change how the model is sampled, which matters because "the same criteria
lead to the same decision across runs" is a published claim about those four
numbers (`docs/local-agent.md`). Streaming is refused rather than faked: a
partially-arrived completion is not a typed document.

## What the configuration is, and where it comes from

Not from this image. The rails configuration travels in the organization pack
under `guardrails`, the chart renders it into a Secret, and it is mounted
read-only at `COHORT_GUARDRAILS_DIR`. The **node** hashes that directory at
start-up and refuses to start unless it matches
`trust.model.guardrails.configHash`, which the officer signed — a check the
container that runs the rails must not be the one to make. The committed
configuration is `guardrails/config.yml` at the repository root.

A pack that signs no rails leaves the mount empty and this container comes up
**inert**: it serves `GET /v1/rails/configs` as an empty list, so one readiness
probe works for an organization with a model and a laboratory without, and it
registers nothing and can reach nothing.

## Two defaults of the library this image changes

- **Usage reporting is off.** 0.25.0 reports adoption events and a heartbeat to
  `events.telemetry.data.nvidia.com` unless opted out. Both documented opt-outs
  are set in the image, in `main.py` and in the Pod spec.
- **Verbose logging is capped.** The library's server constructs every rails
  engine with `verbose=True`, which prints each Colang event and each prompt and
  completion to stdout. In this application a prompt is clinical note text, and
  container stdout is the one thing in this Pod that leaves it. Every
  `nemoguardrails` logger is set to WARNING before the first configuration loads.

## Running it

```sh
docker buildx build -f apps/guardrails/Dockerfile -t cohort-agent/guardrails:dev .

docker run --rm --network host \
  -e COHORT_NODE_RELAY_URL=http://127.0.0.1:8081/internal/model/complete \
  -e COHORT_GUARDRAILS_DIR=/etc/cohort/guardrails \
  -e GUARDRAILS_PORT=8083 \
  -v "$PWD/guardrails:/etc/cohort/guardrails:ro" \
  cohort-agent/guardrails:dev
```

The tests run in the image that ships, not in a virtual environment beside it:

```sh
docker run --rm --entrypoint python \
  -v "$PWD/apps/guardrails/tests:/app/tests:ro" \
  cohort-agent/guardrails:dev -m unittest discover -s /app/tests -t /app
```

## Moving the library

`requirements.txt` pins `nemoguardrails[server]` and all 80 of its dependencies by
version and by hash, and the build installs it with `--require-hashes`. To move
it: re-resolve, replace the file wholesale, rebuild, re-run the measurements in
ADR-010 Q22, and bump `trust.model.guardrails.version` in every pack.

That last step is not enforced, and the gap is worth knowing: the node checks the
**configuration hash** against what the officer signed and refuses to start when
it differs, but the **version** it puts in every `agent.model.call` receipt is the
one the pack declares, not one it read from this container. A pack left naming an
older release would therefore record a version this image does not run. Closing it
means the sidecar reporting its own version and the node holding the pack to it;
until then the version in a receipt is a claim the pack makes.

```sh
pip install --dry-run --ignore-installed --report report.json 'nemoguardrails[server]==<version>'
```
