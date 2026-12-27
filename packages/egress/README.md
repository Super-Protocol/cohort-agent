# @cohort-agent/egress

The single chokepoint between `node` and the network. A deterministic function with no I/O, and the
only module in the workspace that holds the peer transport (`docs/architecture.md` section 5.2,
ADR-004 decision 3).

## The pipeline

Rules run in this order, each failing closed, each producing a receipt:

| # | Rule | What it refuses |
|---|---|---|
| 1 | `envelope-data-parts-only` | a TextPart, a FilePart, no parts, more than one data part |
| 2 | `schema-validation` | a payload that does not validate against the declared schema |
| 3 | `request-basis` | a message that names no admitted exchange, an expired session, a scope or budget it does not have |
| — | *normalisation* | an exact count becomes a suppression marker or a bucket; an exact share becomes a share range |
| 4 | `string-discipline` | a string that is neither a policy vocabulary member nor a boundary token |
| 5 | `no-records` | a path the schema does not declare, a payload larger or deeper than an aggregate, an oversized opaque field |
| 6 | `k-threshold` | a suppression marker that names a `k` the handshake did not admit |
| 7 | `rounding` | a bucket narrower than the admitted width, or off its grid |
| 8 | `share-ranges` | a share narrower than the admitted width, or off the grid |
| 9 | `output-schema` | anything that does not validate against the published schema after all of the above |

ADR-004 lists the rules as schema → strings → records → k → rounding → shares. The order above is
that order with two refinements, both of which only ever reject more: the envelope check comes first
because DataPart discipline is a property of the envelope and not of any payload, and normalisation
runs before the string and record rules so that every later rule sees exactly the bytes that will
cross. The value rules then re-check the normalised value whatever produced it, so a node that
assembles a boundary count itself gets the same answer as one that hands over an exact count.

`k` and the widths come from the handshake decision — `AdmittedSession.scope` — and never from the
message, so the gateway cannot be told a different threshold by the thing it is checking.

## No bypass

Three properties make the chokepoint real, and `src/__tests__/no-bypass.test.ts` checks each one:

1. The package's public exports are an allowlist; nothing it exports can send.
2. `src/` contains no network or process I/O at all — no `node:http`, no `undici`, no `fetch`.
3. The envelope the transport receives is branded and registered by the rule pipeline, and
   `src/seal.ts` is imported by `src/gateway.ts` alone. `createEgressGateway` closes over the
   dispatch and never hands it back out, so there is no call path to the transport that does not
   go through `send`.

## The Lab C line

`src/rules/k-threshold.ts` holds one function and nothing else, because the Lab C demo version
(ADR-007 decision 7) is exactly one changed line there. `src/__tests__/k-threshold.test.ts` pins 9, 10 and 11
at `k = 10`, which is what makes the demo branch fail CI — the documented expectation for that
branch.

## Session budget

A pure function bounds one answer, not a sequence: repeated queries with shifted criteria compose
into more than any single range reveals. The counters live in `apps/node`; the gateway takes the
remaining budget and refuses a `CohortResult` when it is spent. Defaults are in `src/budget.ts`
(3 per passport chain, 10 per day — ADR-004 decision 7).

## Receipts

Every decision returns the `egress.message` attributes of `docs/architecture.md` section 7, which
`apps/node` writes as a span through the `onDecision` hook. A rejection carries `egress.decision`,
`egress.rule` and `egress.reason`, and an empty `message.hash`: a refused message is not stored,
because it may hold exactly the content that was refused and the bundle is publishable by
construction. A reason names the path and the shape of what was wrong, never the value.
