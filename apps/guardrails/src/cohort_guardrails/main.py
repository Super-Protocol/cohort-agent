"""Start the NeMo Guardrails server for this node, on loopback and nothing else.

This is `nemoguardrails server` with four differences, each of which is a
property this deployment has to have rather than a preference (ADR-010 §8.1):

  1. **It binds 127.0.0.1.** The library's CLI binds `0.0.0.0`. This container
     has no container port and no Service, so a wildcard bind would still be
     unreachable from outside the Pod — but "unreachable because nothing routes
     to it" is a fact about the chart, and "unreachable because it is not
     listening" is a fact about the process. The node is the only caller.
  2. **The relay provider is registered before the first configuration loads.**
     `cohort_node_relay` is the only engine a configuration here may name, and it
     resolves to `CohortNodeRelay`, whose one address is the node's loopback
     relay.
  3. **NVIDIA usage telemetry is off.** The library reports adoption events and a
     heartbeat to `events.telemetry.data.nvidia.com` unless opted out
     (`nemoguardrails/telemetry.py`). A container inside a confidential
     perimeter does not report anything anywhere; both documented opt-outs are
     set here as well as in the chart, because a container started by hand must
     be as quiet as one the chart starts.
  4. **No chat UI and no Prometheus exporter.** Both would open a second surface
     in a container whose whole interface is one POST from the node.

The configuration directory is mounted read-only from the organization pack's
Secret and the node refuses to start unless it hashes to the value the officer
signed (`guardrails.service.ts`). This process does not check that hash: it is
the half of the Pod that must not be trusted to vouch for itself.
"""

from __future__ import annotations

import logging
import os
import sys

#: Set before `nemoguardrails` is imported anywhere in this process: the
#: library's opt-out is read when its telemetry module initialises.
os.environ.setdefault("NEMO_GUARDRAILS_NO_USAGE_STATS", "1")
os.environ.setdefault("DO_NOT_TRACK", "1")
os.environ.setdefault("NEMO_GUARDRAILS_DISABLE_CHAT_UI", "true")

DEFAULT_PORT = 8083


def _config_path() -> str:
    path = os.environ.get("COHORT_GUARDRAILS_DIR", "").strip()
    if path == "":
        raise SystemExit("COHORT_GUARDRAILS_DIR is required: the rails configuration comes from the signed pack")
    if not os.path.isdir(path):
        raise SystemExit(f"COHORT_GUARDRAILS_DIR is not a directory: {path}")
    return path.rstrip(os.path.sep)


def _port() -> int:
    raw = os.environ.get("GUARDRAILS_PORT", "").strip()
    if raw == "":
        return DEFAULT_PORT
    try:
        return int(raw)
    except ValueError:
        raise SystemExit(f"GUARDRAILS_PORT must be an integer, got {raw}") from None


def _has_rails(directory: str) -> bool:
    """Whether a rails configuration was mounted here at all.

    A laboratory's pack declares no model and carries no `guardrails` section, so
    its Secret is empty and this directory holds nothing. The container is in its
    Pod all the same, because one listing version has one Pod spec and therefore
    one evidence digest (ADR-010 §8.4) — so an empty mount is a state to come up
    in, not one to exit on. A container that exited here would put every
    laboratory into CrashLoopBackOff for a feature none of them use.
    """
    return any(os.path.isfile(os.path.join(directory, name)) for name in ("config.yml", "config.yaml"))


def _serve_inert(port: int, log: logging.Logger) -> None:
    """The sidecar with nothing to serve, as `records-mcp` is with no dataset.

    It answers the one path the readiness probe asks for, so one probe works in
    both modes, and 404 for everything else. It registers no provider, loads no
    configuration and can reach nothing: there is no relay call it could make.
    """
    import uvicorn
    from starlette.applications import Starlette
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    async def configs(_request: object) -> JSONResponse:
        return JSONResponse([])

    log.info("guardrails sidecar: this pack carries no rails configuration; serving none on 127.0.0.1:%d", port)
    uvicorn.run(
        Starlette(routes=[Route("/v1/rails/configs", configs)]),
        host="127.0.0.1",
        port=port,
        log_level="info",
    )


def main() -> None:
    logging.basicConfig(level=logging.INFO, stream=sys.stdout)
    log = logging.getLogger("cohort-guardrails")

    directory = _config_path()
    port = _port()
    if not _has_rails(directory):
        _serve_inert(port, log)
        return

    import uvicorn
    from nemoguardrails import register_provider
    from nemoguardrails.server import api
    from nemoguardrails.telemetry import DeploymentTypeEnum, set_deployment_type

    from .relay import PROVIDER_NAME, CohortNodeRelay

    # Before the first configuration is loaded, as the CLI does it: a
    # configuration naming an engine the framework does not know fails at load,
    # and that failure should be impossible rather than timed.
    register_provider(PROVIDER_NAME, CohortNodeRelay)
    set_deployment_type(DeploymentTypeEnum.API.value)

    # The library's server constructs every `LLMRails` with `verbose=True`, which
    # turns on `set_verbose(True, llm_calls=True)` — a handler that prints each
    # Colang event and each prompt and completion to stdout. In this application a
    # prompt is clinical note text, and container stdout is the one place inside
    # this Pod that leaves it: the node itself records hashes and never text
    # (ADR-006 decision 4), and the sidecar must hold to the same rule. Every
    # `nemoguardrails` logger is therefore capped at WARNING, which drops those
    # records before any handler sees them — the levels are ours to set, where the
    # handler is the library's to add.
    logging.getLogger("nemoguardrails").setLevel(logging.WARNING)

    # Single-config mode: the pack carries one rails configuration, mounted whole
    # at this path, and the server derives its id from the directory's name. The
    # node sends no id and takes this default, so no second place has to agree
    # with the chart about what the mount is called; a server that somehow came
    # up with no default answers 400 and the node reports an errored model step.
    api.app.rails_config_path = directory
    api.app.disable_chat_ui = True
    api.set_default_config_id(os.path.basename(directory))

    log.info("guardrails sidecar: rails %s on 127.0.0.1:%d, model through the node relay", directory, port)
    uvicorn.run(api.app, host="127.0.0.1", port=port, log_level="info")


if __name__ == "__main__":
    main()
