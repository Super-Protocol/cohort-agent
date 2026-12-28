# ADR-004: A2A message schemas, the egress gateway, and the MCP boundary

Status: accepted after review (SUP-1238). Date: 2026-12-27.

## Context

Everything that crosses an organization's boundary must be a strictly typed message: aggregates
and ranges only, suppressed below a threshold, no raw record, no free text. Inside the perimeter
the agent needs rich access to notes and a model. The two worlds must not share a code path.

## Decision

1. **Protocol**: A2A via `@a2a-js/sdk`, with the pinned fetch injected through `fetchImpl`. The
   gate serves the Agent Card at the SDK's well-known path, unauthenticated, advertising JSON-RPC
   over HTTPS only (a gRPC transport would bypass the pin). Messages use **DataPart only**; a
   TextPart or FilePart anywhere is rejected by the gate before `node` sees it and by the egress
   gateway before anything leaves. Handshake messages are recorded in the bundle like any other.
2. **Schemas** (JSON Schema 2020-12, `additionalProperties: false`, `packages/schemas/a2a/`):
   `HandshakeHello`, `HandshakeProve`, `HandshakeDecision`; `CohortCriteria` (Pharma → Clinic:
   criteria as `{id: enum, op: enum, value: enum | range}`, attribute classes, purpose);
   `LabRequest` (Clinic → Lab: one attribute class, opaque cohort handle, PSI parameters, passport
   chain); `PsiRound` (protocol name, round, opaque bytes; no sizes); `CohortResult` (`cohortSize`
   as a range or a `suppressed` marker with `k`; `dropoutFactor` as a criterion id plus a share
   range; provenance hashes). Every enum is drawn from the vocabulary in the policy set.
3. **Egress gateway** (`packages/egress`): a pure function, the only path from `node` to the
   network. Order of rules: schema validation → string discipline (enum member or
   `^[a-z0-9][a-z0-9._:-]{0,63}$`) → structural absence of records → k-suppression → rounding to
   the admitted bucket width → range-only shares → receipt `egress.message` and storage of the
   message in the session bundle. The admitted `k` and width come from the handshake decision, so
   the gateway cannot be told a different threshold by the message.
4. **Lab C's patch** is one line in `packages/egress/src/rules/k-threshold.ts`. The egress package
   therefore lives in the `node` image, and the patched image has a different digest.
5. **MCP inside**: `records-mcp` exposes `search_notes`, `read_note`, `list_cohort_candidates` to
   `node` over the Pod network only; it is not reachable from the Ingress and is not registered
   with the gate. The local agent's tool loop (notes → model → hypothesis) runs entirely inside
   `node`; its only outward-facing output type is `CohortResult`, which must pass the gateway.
   Built in SUP-1248 (`docs/local-agent.md`): the tools are read-only and annotated so, the
   transport is stateless Streamable HTTP on localhost, the agent's own outputs are typed
   documents with no free-text field, and the conclusion the dashboard shows is node session
   state rather than a receipt, because `agent.model.call` records hashes and no text.

   Two consequences of the 15-second headers timeout of the pinned channel, settled in review:
   an inbound `CohortCriteria` is **acknowledged as soon as it is validated and bound** and the
   agent runs off the request, because a run is one planning call plus a model call per note; and the typed answer therefore travels as a **message of its own** over a session the
   responder opens in the other direction, since by the time there is one the caller holds no open
   request. Binding is what makes accepting early safe: caller host and session id from the gate's
   envelope, exchange hash from the message, all three against the agreement the responder recorded
   when its own engine permitted it — an exchange hash names a proposal, not a peer.
6. **Model calls** go to the Confidential Router over a pinned channel after the pinned-root,
   approved-digest and freshness checks (its host and digest are in the pack). The Router is a
   **model dependency, not a peer**: it runs on `azure-prod`, frozen production whose evidence
   signer is not hardware-bound today, so `requireHardwareBoundSigner` is waived for this endpoint
   only, the observed `signerBinding` is recorded in `agent.model.call`, and `verify` prints
   `model endpoint signer: not hardware-bound`. No production roll is requested for a demo. The
   receipt records hashes of prompt and completion, never text. The Router key lives in the
   organization pack only, with the base path, the model name and the sampling settings, in the
   signed `trust.model` section.

   **Amended by SUP-1296 (2026-12-28):** the key alone leaves that section. `trust.model` keeps the
   base path, the model name and the sampling settings — the reproducibility claim, which is what
   the officer's signature is for — and the key moves to `credentials.modelApiKey`, an unsigned
   top-level sibling of `trust` in the same pack Secret. The reason is ADR-006 decision 5: a node
   archives the signed trust section into its session bundle **verbatim**
   (`trust/<organization>.approved-digests.json`) and `verify` re-checks the officer's signature
   over those bytes, so a credential inside the section travels with every published receipt bundle
   and nothing downstream may strip it. "In the pack and nowhere else" is unchanged; "under the
   officer's signature" is what no longer holds for the key, and it was buying nothing — a key
   swapped by whoever can write that Secret is a compromise of the Secret itself.

   SUP-1248 added one thing this decision did not anticipate: the endpoint serves **no identity
   document**. `identity.json` is this application's document and the Router does not run this
   application, so `verifyModelEndpoint` answers with a `VerifiedEndpoint` that carries no
   identity and cannot be read as a peer. That is a difference in kind, not a second waiver: a
   Cohort Agent peer serving no identity document is still BLOCKED.
7. **Session budget**: a pure egress function bounds one answer, not a sequence. `apps/node`
   keeps a per-requester, per-dataset budget of `CohortResult` messages per passport chain
   (default 3) and per day (default 10); exhaustion is a Deny with a receipt. Defaults are Q13.

## Alternatives considered

- **Free-text A2A with a classifier on egress.** A classifier is probabilistic; the storyboard
  says "forbidden by default" and the schemas make that structural. Rejected.
- **MCP across the boundary** (expose a tool server to the peer). It would put a query interface on
  the perimeter, which is the clean-room model the pitch argues against. Rejected.
- **gRPC/protobuf instead of A2A JSON.** Tighter typing, but A2A is the standard named in the
  video and the SDK validates DataPart payloads against our schemas anyway. Rejected.
- **Egress as a sidecar proxy** (nginx-style, as the marketplace does for datasets). Network-level
  allow-lists are complementary but cannot round a number or check a schema. The gateway is code;
  a network egress sidecar can be added at listing level later without changing this decision.

## Consequences

- `packages/egress` needs exhaustive unit tests, including a test that the Lab C one-liner is
  caught by the suite (the demo branch is expected to fail CI, and that is documented).
- Messages stored in the bundle are safe to publish by construction; the bundle for the recorded
  session can go public with the repository.
- The dashboard renders exactly what crossed, from the same stored messages.
