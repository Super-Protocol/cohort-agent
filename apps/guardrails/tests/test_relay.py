"""The provider that is the sidecar's only way to reach a model (ADR-010 §8.1).

`unittest` from the standard library rather than pytest, and run inside the built
image rather than in a virtual environment of its own: what these assert about is
the code that ships, with the library version the image pins, and CI already
builds that image (`ci.yml`, the `guardrails` leg).

    docker run --rm --entrypoint python \
      -v "$PWD/apps/guardrails/tests:/app/tests:ro" \
      cohort-agent/guardrails:ci -m unittest discover -s /app/tests -t /app
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

from nemoguardrails import ChatMessage

from cohort_guardrails.relay import CohortNodeRelay, RelayUnavailableError, messages_of


class FakeRelay:
    """The node's `POST /internal/model/complete`, as the provider meets it."""

    def __init__(self, status: int = 200, body: object | None = None) -> None:
        self.received: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler's name
                length = int(self.headers.get("content-length", "0"))
                outer.received.append(json.loads(self.rfile.read(length) or b"{}"))
                payload = json.dumps({"text": "{\"findings\": []}"} if body is None else body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args: object) -> None:
                return

        self._server = HTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    @property
    def url(self) -> str:
        host, port = self._server.server_address[0], self._server.server_address[1]
        return f"http://{host}:{port}/internal/model/complete"

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


class MessagesTest(unittest.TestCase):
    def test_a_chat_prompt_travels_as_the_messages_it_is(self) -> None:
        self.assertEqual(
            messages_of([ChatMessage.from_system("extract"), ChatMessage.from_user("note 1")]),
            [{"role": "system", "content": "extract"}, {"role": "user", "content": "note 1"}],
        )

    def test_a_string_prompt_travels_as_one_user_message(self) -> None:
        """A Colang rail still produces a completion-style prompt; the relay has one shape."""
        self.assertEqual(messages_of("judge this"), [{"role": "user", "content": "judge this"}])

    def test_a_multi_part_content_block_is_refused(self) -> None:
        """Images and files cannot reach the Router through this relay, and are not faked."""
        with self.assertRaises(RelayUnavailableError):
            messages_of([{"role": "user", "content": [{"type": "text", "text": "x"}]}])

    def test_a_prompt_with_no_messages_is_refused(self) -> None:
        with self.assertRaises(RelayUnavailableError):
            messages_of([])


class RelayUrlTest(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = os.environ.get("COHORT_NODE_RELAY_URL")

    def tearDown(self) -> None:
        if self._saved is None:
            os.environ.pop("COHORT_NODE_RELAY_URL", None)
        else:
            os.environ["COHORT_NODE_RELAY_URL"] = self._saved

    def test_the_sidecar_has_no_model_without_one(self) -> None:
        os.environ.pop("COHORT_NODE_RELAY_URL", None)
        with self.assertRaises(RelayUnavailableError):
            CohortNodeRelay()

    def test_an_address_off_loopback_is_refused(self) -> None:
        """The one container that must never reach the network does not get an address on it."""
        for url in ("http://api.router.superprotocol.com/v1", "https://127.0.0.1:8081/internal/model/complete"):
            os.environ["COHORT_NODE_RELAY_URL"] = url
            with self.subTest(url=url), self.assertRaises(RelayUnavailableError):
                CohortNodeRelay()


class GenerateTest(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = os.environ.get("COHORT_NODE_RELAY_URL")

    def tearDown(self) -> None:
        if self._saved is None:
            os.environ.pop("COHORT_NODE_RELAY_URL", None)
        else:
            os.environ["COHORT_NODE_RELAY_URL"] = self._saved

    def _relay(self, **kwargs: object) -> tuple[FakeRelay, CohortNodeRelay]:
        relay = FakeRelay(**kwargs)  # type: ignore[arg-type]
        self.addCleanup(relay.close)
        os.environ["COHORT_NODE_RELAY_URL"] = relay.url
        return relay, CohortNodeRelay(model="qwen/qwen3-coder-next")

    def test_it_asks_the_node_and_returns_what_the_node_answered(self) -> None:
        relay, model = self._relay()
        answer = asyncio.run(model.generate_async([ChatMessage.from_user("note 1")]))
        self.assertEqual(answer.content, '{"findings": []}')
        self.assertEqual(relay.received, [{"messages": [{"role": "user", "content": "note 1"}]}])

    def test_it_sends_nothing_but_messages(self) -> None:
        """Sampling is the officer's, on the node's side of the relay: a temperature this
        provider forwarded would let a rails configuration change how the model is sampled
        without re-signing the pack it is sampled under (`docs/local-agent.md`)."""
        relay, model = self._relay()
        asyncio.run(model.generate_async("judge this", temperature=1.9, max_tokens=99, stop=["\n"]))
        self.assertEqual(list(relay.received[0]), ["messages"])

    def test_a_non_200_is_an_error_of_the_model_step(self) -> None:
        _relay, model = self._relay(status=503)
        with self.assertRaises(RelayUnavailableError):
            asyncio.run(model.generate_async("x"))

    def test_an_answer_with_no_text_is_an_error_of_the_model_step(self) -> None:
        """Never an empty completion: an outage reported as an answer is a cohort one note short."""
        _relay, model = self._relay(body={"error": "no completion is in flight"})
        with self.assertRaises(RelayUnavailableError):
            asyncio.run(model.generate_async("x"))

    def test_an_unreachable_node_is_an_error_of_the_model_step(self) -> None:
        os.environ["COHORT_NODE_RELAY_URL"] = "http://127.0.0.1:1/internal/model/complete"
        model = CohortNodeRelay()
        with self.assertRaises(RelayUnavailableError):
            asyncio.run(model.generate_async("x"))

    def test_streaming_is_refused_rather_than_faked(self) -> None:
        """A partially-arrived completion is not a typed document (`model.port.ts`)."""
        _relay, model = self._relay()

        async def drain() -> None:
            async for _chunk in model.stream_async("x"):
                pass

        with self.assertRaises(RelayUnavailableError):
            asyncio.run(drain())

    def test_it_reports_itself_as_the_relay(self) -> None:
        _relay, model = self._relay()
        self.assertEqual(model.provider_name, "cohort_node_relay")
        self.assertEqual(model.model_name, "qwen/qwen3-coder-next")


if __name__ == "__main__":
    unittest.main()
