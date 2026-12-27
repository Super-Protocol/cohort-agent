# @cohort-agent/schemas

The typed messages that cross an organization boundary, and nothing else.

`a2a/` holds the JSON Schemas (2020-12, `additionalProperties: false`) the Agent Card advertises,
one file per message of `docs/architecture.md` section 5.1:

| Schema | Direction | Content |
|---|---|---|
| `CohortCriteria` | Pharma → Clinic | criteria as enum id / op / value, attribute classes, purpose |
| `LabRequest` | Clinic → Lab | one attribute class, an opaque cohort handle, PSI parameters, the passport chain |
| `PsiRound` | Clinic ↔ Lab | protocol, round, opaque protocol bytes — **no set sizes** |
| `CohortResult` | Lab → Clinic → Pharma | a count as a bucket or a suppression marker, shares as ranges, provenance hashes |

The handshake messages (`HandshakeHello`, `HandshakeProve`, `HandshakeDecision`) are the gate's and
land with SUP-1243.

Three things are worth knowing before adding a field.

**Every string is a token.** `^[a-z0-9][a-z0-9._:-]{0,63}$`, from `common.schema.json`. There is no
free-text field in any schema, and that is what makes "no free text on the boundary" structural
rather than a classifier's opinion (ADR-004). The two exceptions are protocol material — passport
tokens and PSI bytes — which are base64 by their own patterns and bounded in length.

**Every payload names itself.** `messageType` is a `const` in each schema. The receive side does not
try each schema in turn: `validateInbound` reads `messageType`, and a payload that names no
advertised schema is dropped without being matched against any of them.

**A count has no exact form here.** `CohortResult` can carry `{kind: "range", low, high, width}` or
`{kind: "suppressed", k}` and nothing else. The pre-boundary form with an exact count exists only
inside `@cohort-agent/egress`, which is the thing that turns one into the other.

## Using it

```ts
import { inspectEnvelope, sharedValidator } from '@cohort-agent/schemas'

// Receive side: DataPart discipline first, then the payload.
const inspection = inspectEnvelope(message)
if (!inspection.ok) return reject(inspection.reason)
const result = sharedValidator().validateInbound(inspection.dataParts[0])
```

`inspectEnvelope` accepts both part encodings in `@a2a-js/sdk` 1.3 — the protobuf-derived
`content.$case` shape of the 1.x types and the `kind` shape of the A2A v0.3 wire format and the
SDK's `compat/v0_3` types — and rejects a TextPart, a FilePart or an unrecognisable part in either.
