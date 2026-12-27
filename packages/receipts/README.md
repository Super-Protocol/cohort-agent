# @cohort-agent/receipts

Signed OpenTelemetry spans: the record of what a node did, in a format a customer opens with their
APM tool and a third party checks without us (`docs/architecture.md` section 7, ADR-006).

## What is signed

The object `{resource, scope, span}` — the span's OTLP JSON form **together with** its Resource and
InstrumentationScope, because in OTLP JSON those live outside the span and the node binding is a
Resource attribute. It is canonicalised with JCS (RFC 8785) and signed ES256 with the **receipt
key**, generated inside the workload at start (WebCrypto, non-extractable) and published in
`identity.json`.

Signatures are detached (RFC 7797 `b64: false`, serialised as `protected..signature`): the payload
is the bundle's own copy of the span, so a signature is bound to the file `verify` reads rather than
to a second copy of it.

`SpanProcessor.onEnd` is synchronous and WebCrypto signing is not, so `onEnd` only enqueues and a
worker chain signs. `forceFlush()` and `shutdown()` drain that chain and raise anything that failed:
a session cannot be closed while a span is unsigned, which is what keeps `handshake.outcome` — the
last span of a session — from ever being written without a signature.

## Binding to Deployment Evidence

receipt key → `identity.json` → served on the hostname whose TLS leaf is in the node's evidence →
observed and recorded by the peer in its own signed `handshake.peer.identity` span. Every receipt
carries the node's `cohort.node.evidence_digest`, `cohort.node.evidence_host`,
`cohort.node.spiffe_id`, `cohort.node.cloud_build` and `cohort.session_id` as Resource attributes,
inside the signature.

## The store and the bundle

```
<root>/<session-id>/journal/receipts.jsonl   the workload's own append-only log
<root>/<session-id>/bundle/                  this node's part, in the layout of ADR-006
  manifest.json                              sha256 of every file below
  spans/<node>.otlp.json                     standard OTLP ExportTraceServiceRequest
  signatures/<node>.jsonl                    {spanId, jws} per span
  identity/<node>.json                       identity.json as published
  messages/<hash>.json                        every message that crossed
  …                                          evidence/, trust/, policies/, requests/, tokens/ …
```

The store is append-only on purpose: the only operations are "append a receipt" and "put a file that
is already final". Re-putting identical bytes is a no-op so a retried step is idempotent; putting
different bytes at a path that exists is an `AppendOnlyViolation`. Nothing deletes or truncates, and
the journal is kept outside the bundle so the bundle directory is exactly what a verifier walks.

A name that would put a file outside the store is an `InvalidReceiptPath` rather than an
append-only question: the session id and the node name become a directory and a file name, so each
has to be a single path segment, and a relative path handed to `putArtifact` is refused the same
way.

`cohort-receipts export --session <dir>` writes the spans file, the signatures file and the
manifest. The public `verify` CLI is stage 4 (SUP-1250); `src/__tests__/helpers/verify-bundle.ts` is a
throwaway verifier that covers the steps a stage-2 bundle can prove — manifest, identity signature,
every span signature, the evidence binding, and every `egress.message` hash against a stored
message.

## Keys

`generateNodeKey()` makes both the receipt key and the client identity key: two keys, because a
compromise of the long-lived A2A identity must not also forge history (ADR-006). The private key is
non-extractable; WebCrypto applies that to the private key only, so the public JWK can still be
published.
