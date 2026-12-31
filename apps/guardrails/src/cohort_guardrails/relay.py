"""The only model this sidecar can reach: the node's loopback relay.

NeMo Guardrails asks its main model for two kinds of thing — the completion the
caller wanted, and whatever an LLM-backed rail needs to judge a prompt. Both go
through this provider, and this provider has exactly one address:
`POST <COHORT_NODE_RELAY_URL>`, the node's `/internal/model/complete`
(ADR-010 §8.1).

Three properties are deliberate, and all three are properties of *not* using the
stock OpenAI-compatible client:

  - **The sidecar cannot reach the Router.** It holds no API key, knows no
    hostname and has no pinned channel; the node makes that call, over the
    channel its own evidence check pinned, exactly as it did before the rails
    existed.
  - **The sidecar cannot change how the model is sampled.** The relay accepts
    messages and nothing else: temperature, `top_p`, the seed and the token
    limit come from the signed pack on the node's side, so the determinism claim
    of `docs/local-agent.md` survives a rails configuration change.
  - **The relay is not a chat API.** One field in, one field out. An
    OpenAI-shaped loopback surface would be a general-purpose proxy to the
    Router for anything that can reach localhost inside this Pod.

Streaming is refused rather than faked: a partially-arrived completion is not a
typed document (`model.port.ts`), and the node never asks for one.
"""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from typing import Any, Optional, Union
from urllib.parse import urlparse

import httpx
from nemoguardrails import ChatMessage, LLMResponse, LLMResponseChunk

PROVIDER_NAME = "cohort_node_relay"

#: How long a relay call may take. The node's own call to the Router sits inside
#: it, so this is the Router's latency plus loopback; `ClinicAgentService` asks
#: again once for a completion that never arrived, and a rails call that hangs
#: past this is reported to the node as an error of the model step rather than as
#: a conclusion (ADR-010 §8.1).
DEFAULT_TIMEOUT_SECONDS = 180.0


class RelayUnavailableError(RuntimeError):
    """The node's relay could not be reached, or answered something unusable.

    Raised rather than smoothed over: a model step whose completion did not
    arrive is an error of that step. The node turns it into a refused batch and
    says so in the receipts; a sidecar that answered with a plausible-looking
    empty completion would turn an outage into a cohort one note short.
    """


def _relay_url() -> str:
    url = os.environ.get("COHORT_NODE_RELAY_URL", "").strip()
    if url == "":
        raise RelayUnavailableError(
            "COHORT_NODE_RELAY_URL is required: this sidecar has no model of its own and no second address to try"
        )
    parsed = urlparse(url)
    # Loopback and plain HTTP, asserted here as well as in the chart: the node and
    # this container share a network namespace, and a relay URL pointing anywhere
    # else would be this Pod reaching the network from the one container that must
    # never do so (architecture 1.1).
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost"):
        raise RelayUnavailableError(f"COHORT_NODE_RELAY_URL must be http:// on 127.0.0.1, got {url}")
    return url


def _timeout() -> float:
    raw = os.environ.get("COHORT_NODE_RELAY_TIMEOUT_SECONDS", "").strip()
    if raw == "":
        return DEFAULT_TIMEOUT_SECONDS
    try:
        seconds = float(raw)
    except ValueError as cause:
        raise RelayUnavailableError(f"COHORT_NODE_RELAY_TIMEOUT_SECONDS must be a number, got {raw}") from cause
    if seconds <= 0:
        raise RelayUnavailableError(f"COHORT_NODE_RELAY_TIMEOUT_SECONDS must be positive, got {raw}")
    return seconds


def messages_of(prompt: Union[str, list[ChatMessage], list[dict[str, Any]]]) -> list[dict[str, str]]:
    """The relay's one input: a list of `{role, content}`.

    A plain string is the completion-style prompt a Colang rail still produces;
    it travels as a single user message, because the relay has one shape and the
    node should not have to know which rail asked.
    """
    if isinstance(prompt, str):
        return [{"role": "user", "content": prompt}]

    messages: list[dict[str, str]] = []
    for message in prompt:
        if isinstance(message, ChatMessage):
            role = message.role.value
            content = message.content
        else:
            role = str(message.get("role", "user"))
            content = message.get("content")
        if isinstance(content, list):
            # A multi-part content block (images, files) cannot reach the Router
            # through this relay and is not something this application produces.
            raise RelayUnavailableError("the relay carries text messages only")
        messages.append({"role": role, "content": "" if content is None else str(content)})
    if len(messages) == 0:
        raise RelayUnavailableError("a completion was asked for with no messages in it")
    return messages


class CohortNodeRelay:
    """A NeMo Guardrails `LLMModel` whose backend is the node (ADR-010 §8.1)."""

    def __init__(self, model: str = "cohort-node-relay", **_ignored: Any) -> None:
        # Everything NeMo passes beside the name — `parameters` from config.yml —
        # is ignored on purpose. The sampling settings are the officer's, on the
        # node's side of the relay; accepting them here would let a rails
        # configuration change how the model is sampled without re-signing the
        # pack it is sampled under.
        self._model = model
        self._url = _relay_url()
        self._timeout = _timeout()

    @property
    def model_name(self) -> str:
        return self._model

    @property
    def provider_name(self) -> Optional[str]:
        return PROVIDER_NAME

    @property
    def provider_url(self) -> Optional[str]:
        return self._url

    async def generate_async(
        self,
        prompt: Union[str, list[ChatMessage]],
        *,
        stop: Optional[list[str]] = None,
        **_kwargs: Any,
    ) -> LLMResponse:
        payload = {"messages": messages_of(prompt)}
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                response = await client.post(
                    self._url,
                    content=json.dumps(payload),
                    headers={"content-type": "application/json", "accept": "application/json"},
                )
        except httpx.HTTPError as cause:
            # The message says which address failed and nothing about what was
            # being asked: a prompt here is note text.
            raise RelayUnavailableError(f"the node relay at {self._url} could not be reached") from cause
        if response.status_code != 200:
            raise RelayUnavailableError(f"the node relay at {self._url} answered {response.status_code}")
        try:
            body = response.json()
        except ValueError as cause:
            raise RelayUnavailableError(f"the node relay at {self._url} answered something that is not JSON") from cause
        text = body.get("text") if isinstance(body, dict) else None
        if not isinstance(text, str):
            raise RelayUnavailableError(f"the node relay at {self._url} answered no completion text")
        return LLMResponse(content=text, model=self._model)

    async def stream_async(
        self,
        prompt: Union[str, list[ChatMessage]],
        *,
        stop: Optional[list[str]] = None,
        **_kwargs: Any,
    ) -> AsyncIterator[LLMResponseChunk]:
        raise RelayUnavailableError("the node relay does not stream; a partially-arrived completion is not a document")
        yield  # pragma: no cover - makes this an async generator, as the protocol requires
