# The local agent: notes, MCP, the Confidential Router, and one typed decision

Status: implemented in SUP-1248 (stage 3 of SUP-1237). Author: Developer.
Date: 2026-12-27. Binding spec: `docs/architecture.md` sections 1.1, 5.3 and 7,
ADR-004 items 5 and 6, ADR-006 decision 4, ADR-007 item 8.

Scene 2 of the storyboard is an agent inside the Clinic's perimeter reading
unstructured discharge notes, answering Pharma's typed criteria, noticing that
biomarker X is absent from the records and **deciding** that a laboratory has to
be involved. This document is what that is made of, and why each part is where it
is. Raw text never leaves the perimeter; the only thing that does is a typed
message through the egress gateway.

## 0. Who starts it, and who waits

Nothing outside a Pod can reach `/internal/*` on a published cluster space (measured on
`cohort-dev`, SUP-1269), so the node that holds a study brief is what begins the first act —
`CohortDriverService`, on the mandate the pack already carries. It waits until its own evidence and
the evidence of each organization the brief names are readable (a space that is not published yet
is a retry, not a failure), attests the peer, evaluates its own proposal against its own boundary,
handshakes, and on ADMITTED sends the criteria.

Nobody then waits on the agent. A `CohortCriteria` is acknowledged as soon as it is validated and
bound, and the reading happens off the request: a run is one planning call plus a model call per
batch of notes, and the caller is on a pinned channel whose headers timeout is 15 s. The answer
travels as a message of its own, over a session the Clinic opens in the other direction — the same
path it uses to reach a laboratory. `SessionStateService.settled` is what a dashboard or a suite
waits on instead, and a run that fails is logged against the exchange it belongs to rather than
becoming an unhandled rejection.

Binding is the other half of accepting early. The caller host and the session id come from the
gate's envelope, the exchange hash from the message, and all three are compared against the
agreement the responder recorded when its own engine permitted it (`AdmittedExchangeStore`). An
exchange hash names a proposal and not a peer: without the binding, any admitted organization could
make the Clinic read 120 notes and spend thirteen model calls on an exchange it never agreed to,
and the egress rules refusing the result afterwards would be too late.

## 1. The shape of a run

```mermaid
sequenceDiagram
  participant P as Pharma node
  participant G as Clinic gate
  participant N as Clinic node (agent)
  participant M as records-mcp
  participant R as Confidential Router

  P->>G: CohortCriteria (A2A, pinned channel, admitted session)
  G->>N: /internal/a2a
  N->>N: bind to the admitted exchange
  N-->>G: accepted
  Note over N: the agent runs off the request
  N->>R: plan (system + user prompt)
  R-->>N: typed plan
  N->>M: list_cohort_candidates (probe per attribute class)
  N->>M: list_cohort_candidates (narrowing)
  N->>M: read_note × candidates
  N->>R: extract (batch of notes)
  R-->>N: typed findings per note
  N->>N: count, dropout, coverage → CohortAssessment
  N->>P: CohortResult, or a lab request first (SUP-1246)
```

Every arrow on the Clinic's side stays inside the Pod. `records-mcp` listens on
localhost and is not behind the Ingress; the Router is reached over the pinned
channel its evidence was verified on.

## 2. The three parts, and what each one is allowed to decide

| Part | Where | Decides |
|---|---|---|
| `records-mcp` | `apps/records-mcp` | Nothing. Three read-only tools over the organization's notes. |
| The model | Confidential Router | What a note *says* — a member of a closed vocabulary, or the number the note states where the vocabulary's members are bands over one — and which terms would find a fact in prose. |
| `ClinicAgentService` | `apps/node/src/agent` | Everything else: which band a stated number falls in, what counts, what each criterion removed, which attribute class nobody reported, and therefore whether a laboratory is needed. |

That split is the answer to "can an agent be trusted at a privacy boundary". The
model reads prose and reports vocabulary members; **the decision is computed**
(`apps/node/src/agent/cohort.ts`), so a reviewer can check it and a test can pin
it down.

The line between the two is drawn at arithmetic, and SUP-1278 is why it is drawn
there and not a step later. `age.band`'s members are bands over an age, and the
note states the age as a number: asking the live Router for the band asked it to
read 53 out of a note *and* put 53 in a band, and the band is the part it got
wrong — 53 came back as `55-64`, 42 as `45-54`, consistently enough to move the
cohort and never the same way twice. So the model is asked for the number and
`normaliseValue` (`apps/node/src/agent/vocabulary.ts`) bands it. An answer this
node will not take is handled in §5a.

## 3. The MCP server

`records-mcp` registers exactly the three tools architecture 5.3 names, each
annotated `readOnlyHint` and `destructiveHint: false`:

- `search_notes({ terms, limit })` — every note line containing one of the terms,
  with the note reference and the line number.
- `read_note({ noteId })` — one note in full. The only tool that returns a whole
  record.
- `list_cohort_candidates({ terms, limit })` — the notes mentioning at least one
  term, plus `noteCount` for the whole corpus and `truncated` when the limit cut
  the list. `noteCount` is what coverage is reported against, so "how much did you
  look at" has an answer that does not depend on the agent having counted
  correctly, and a `truncated` answer makes the run `not-answerable`: the notes it
  left out are notes nobody looked at, and a coverage conclusion over them would
  be a claim about records that were never read.

There is no tool that writes, and the test asserts the *absence of the name*
rather than a refusal: a refusing write tool would still be a write tool in the
surface a reviewer reads.

Transport is Streamable HTTP, stateless: one `McpServer` and one transport per
request, so a request cannot observe what another did. The server is present in
every deployment and inert where the pack carries no dataset pointer — the tool
list is identical everywhere, because one listing version attests to one digest
and a node whose advertised surface depended on its Secret would make "approved
digest" mean less than it says (ADR-007 item 6).

## 4. The model dependency

The Confidential Router is **not a peer** (architecture 5.3). Before the first
completion, `PeerVerifier.verifyModelEndpoint()` pins the TLS leaf, verifies the
Deployment Evidence served on that very channel against the roots the privacy
officer pinned, and checks the digest is one the pack approves. Two things differ
from a peer check, and they differ in different ways:

- **The hardware-bound signer requirement is waived**, for this endpoint only,
  because the Router runs on `azure-prod` — frozen production whose evidence
  signer is not hardware-bound today, and a production roll is not requested for
  a demo. The observed binding is recorded in every `agent.model.call` receipt
  and `verify` prints `model endpoint signer: not hardware-bound` for it.
- **No identity document is required**, and that is not a second waiver.
  `/.well-known/cohort-agent/identity.json` is *this application's* document; the
  Router does not run this application and serves no such path. So
  `verifyModelEndpoint` answers with a `VerifiedEndpoint` — the platform's
  evidence and nothing more — which carries no identity and therefore cannot be
  mistaken for a peer anywhere the type is read.

Everything else is unchanged: a root the pack did not pin is still untrusted, a
digest it did not approve is still refused, and a stale bundle is still stale. A
refusal happens **before a byte of a prompt leaves** (`router-model.spec.ts`).

The endpoint, the model name, the API key and the sampling settings live in the
organization pack's signed `trust.model` section and nowhere else — there is no
listing parameter for the key (architecture 1, ADR-007 item 6).

## 5. Determinism: what the recording's claim rests on

> the same synthetic data and criteria lead to the same "need a lab" decision
> across runs

Four things make that true, in descending order of how much work they do:

1. **The decision is not the model's.** `needs-lab` is computed from the coverage
   of the requested attribute classes over the notes that were read. A model that
   phrased its findings differently but read the notes the same way reaches the
   same decision, because the decision is arithmetic over typed findings.
2. **The corpus is a pure function of a seed.** `data/synthetic/generate.mjs`
   writes it and CI checks the committed files against the generator byte for
   byte, so "the same synthetic data" is a checkable statement and not a habit.
3. **Pharma's side has no model in it.** The criteria are a rewriting of a typed
   study brief into `CohortCriteria`, both drawn from the closed policy
   vocabulary. Putting a model in front of a document that is already typed would
   add a source of non-determinism to a step with no ambiguity in it. The
   reasoning in this application is where the input is genuinely unstructured —
   the Clinic's notes — and nowhere else.
4. **The sampling settings are pinned and sent on every call.** From the pack's
   `trust.model.sampling`, recorded here so the number is in one place:

   | Setting | Value | Why |
   |---|---|---|
   | `temperature` | `0` | Greedy decoding; the extraction task has one right answer per note. |
   | `top_p` | `1` | With `temperature: 0` it changes nothing, and sending it means the request does not depend on an endpoint default. |
   | `seed` | `1248` | Fixed, so an endpoint that honours it answers the same way twice. |
   | `max_tokens` | `2048` for a plan, `4096` for a live extraction run | A batch of ten notes' findings fits well inside it; a truncated completion does not parse and the batch is refused rather than half-counted. |

   A `seed` is a courtesy from an endpoint, not a guarantee: batched inference can
   reorder floating-point reductions whatever the seed says. That is why point 1
   is first on this list and the verification of the claim is a test that runs the
   whole agent against the live Router twice
   (`apps/node/src/agent/__tests__/live-router.spec.ts`, opt-in).

## 5a. What the agent takes from a completion, and what it refuses

SUP-1278 is the reason this section exists. The opt-in live suite caught the
agent reporting a cohort of **0** with `notesRefused: 0`, `needs-lab`, and the
right missing attribute class — a run whose every number looked healthy and whose
cohort was nobody. The Router had answered every `criterionId` with an **attribute
class** id, because a run hands the model two lists of lower-case dotted tokens
and, on the committed brief, they even share a member (`age.band`). `dx.c50` has
no closed domain, so the entry passed the vocabulary filter; `dx.primary` was then
on no note; the first criterion removed all 120. A wrong answer had become a
plausible one, and the thing that made it plausible was that the agent *dropped*
what it would not accept instead of refusing it.

So the rule is drawn at whether the answer to a criterion is missing or merely
surplus:

| What the completion did | What the agent does |
|---|---|
| Named a `criterionId` this request never sent | **Refuses the finding**; the note is counted in `notesRefused` |
| Gave a value outside its criterion's closed vocabulary | **Refuses the finding**; same count |
| Reported a note that was not in the batch, or reported one twice | Drops it — the model does not add records to a cohort |
| Reported an attribute class nobody asked about (`dx.c34` beside the requested `dx.c50`) | Drops that class, keeps the note, logs it — surplus cannot change the coverage of a class that *was* asked about |
| Stated the number for a banded criterion | Bands it (`normaliseValue`) |
| Stated a number no band covers | `null` — a fact the request's vocabulary cannot express is a non-match, not a refusal |
| Wrapped the findings differently than asked (bare array, an array around the object, `findings` as a single finding, one object per note, an array it never closes) | Unwraps and reads them |
| Did not parse, or did not match the published shape | Refuses the whole batch |

The last two are not the same leniency twice. Wrapping is not content: every one
of those shapes carries exactly the findings that were asked for, they were all
observed from the live Router over the committed corpus, and refusing ten notes
over a missing pair of braces costs the cohort ten notes for a reason nobody
watching the run would call a failure. What is never tolerated is what the
findings *say* — that still goes through `noteFindingsSchema` and then through the
checks on the ids it names.

The planning call failed the same way and failed closed. Asked for `probes` keyed
by attribute class and `narrowing` keyed by criterion id, the Router answered
`{"criterionId": "dx.primary eq c50"}` — the whole line from the prompt, not the
id on it — and `coversRequest` refused the plan, so **every live run silently used
the deterministic fallback**. The prompt now carries the plan's shape with this
request's ids already in their fields and asks the model to change nothing but the
terms: an id the model never has to place cannot be misplaced, and what is left for
it to decide is the terms, which is the part of a plan a model is actually for.

One more thing the fallback had been hiding. A model plans in the phrasings a note
would use — "second-line systemic therapy" — and this corpus states that same fact
eight other ways, so a plan that reads only its own phrasings leaves matching notes
unread and the cohort comes out short with nothing in the assessment saying why.
The narrowing the agent sends is therefore the union of the plan's terms **and the
deterministic plan's**: a plan may widen what is read and may not narrow it below
what a run without a model would have read.

## 6. The prompts

Committed in `apps/node/src/agent/prompts.ts`, so a reviewer reads the same words
the model did and the deployment digest covers them. Three rules are in every
prompt:

1. **Answer with JSON of this shape and nothing else.** Every completion is parsed
   against a zod schema in `contracts.ts`; prose that does not parse is not an
   answer, it is a refusal, and the agent falls back deterministically — and says
   so in the `agent.plan` receipt (`agent.plan_source`) and in the log.
2. **Never restate a note.** The model is asked for values from a closed
   vocabulary, never for a summary, so no step of this loop has prose about a
   patient as its natural output.
3. **Every id belongs to exactly one list, and the prompt says which list and
   quotes the id.** Added in SUP-1278, for the reason §5a gives: a run sends two
   lists of lower-case dotted tokens that share a member, and nothing in the old
   prompts said which field each list's ids belonged in. Each list now names its
   field, each id is quoted so it cannot be read as part of the line it sits on,
   and the plan's ids are not the model's to place at all.

## 7. The guardrail

The agent's free-text reasoning never reaches the egress gateway. That holds
structurally, in three layers, and each is tested:

- **There is no field for it.** Every output of the agent (`CohortPlan`,
  `NoteFinding`, `CohortAssessment`) is typed, and every string in it is a
  boundary token. A test walks an assessment and asserts that of every string
  *value* (`cohort.spec.ts`).
- **One endpoint, one shape.** `GET /internal/session` is the node's own session document
  (`nodeSessionSchema`, SUP-1249), and the agent's conclusion reaches the screen through it:
  `SessionViewService` reads `SessionStateService` for the conclusion line, the typed assessment
  and the sponsor's verdict, and the projection for what the receipts count. One source for the
  agent's state, so the line on screen cannot say something the decision does not. The exact
  cohort count is in that document and in no other: the public status a gate serves is the reduced
  one, and a test asserts the count is not in it.
- **The conclusion the dashboard shows is session state, not a receipt.**
  `agent.model.call` records `prompt.hash` and `completion.hash` and no text by
  design, so the agent's conclusion is not recoverable from the receipts — the
  node tells the dashboard what it decided over its localhost surface
  (`SessionStateService`, `apps/dashboard/src/lib/session.ts`). `verify` cannot
  and does not check that line, and it never crosses a boundary. The exact cohort
  count lives there too: `agent.conclusion` records only whether the count cleared
  the floor the policy set delegates (`agent.matching_count_band`), because a
  bucket would need the admitted width — which the responder does not hold until
  the passport carries it (SUP-1247) — and a finer grid than the bucket that
  crossed would make a publishable bundle say more than the message in it.
- **The gateway refuses it anyway.** The end-to-end suite pushes the reasoning at
  the gateway as prose in a typed field, as an undeclared field and as a non-data
  part, and asserts each refusal, that the message is not stored, and that the
  refusal's own diagnostics quote none of it (a rejected value travels as its
  shape).

## 8. Configuration

Everything organization-specific is in the signed pack (ADR-007 item 6). What the
environment carries is where things are:

| Variable | Container | Meaning |
|---|---|---|
| `COHORT_PACK_FILE`, `COHORT_DATA_ROOT` | `records-mcp` | The pack and the corpus root. The same two values in every deployment; the pack's `datasetId` chooses the directory under the root, and a pack with no pointer leaves the server inert. The signature is not checked here and that is deliberate — see below. |
| `COHORT_DATASET_DIR` | `records-mcp` | An explicit directory, overriding the two above. Development and the suites. |
| `RECORDS_MCP_HOST`, `RECORDS_MCP_PORT` | `records-mcp` | Where it listens. Defaults to `127.0.0.1:8082` — the Pod network, never the Ingress. |
| `COHORT_RECORDS_MCP_URL` | `node` | Where the node reaches it: `http://127.0.0.1:8082/mcp`, the same everywhere. |
| `COHORT_STUDY_BRIEF` | `node` | A study brief from a file, overriding the pack's. Development and the suites. |
| `COHORT_DRIVER_AUTOSTART`, `COHORT_DRIVER_INTERVAL_MS`, `COHORT_DRIVER_TIMEOUT_MS` | `node` | Whether the opening act starts itself, and how it waits. |

The **study brief is in the signed pack** (`trust.study`), like the dataset pointer and everything
else organization-specific: a chart value naming it would be rendered into the manifest and every
role would attest to a different digest, so "approved digest" would mean "approved role deployment"
(ADR-007 item 6). The dataset pointer is in the pack for the same reason, which is why
`records-mcp` reads the pack rather than taking a directory from the chart.

`records-mcp` does **not** verify the officer's signature over that pack, and that is a decision
rather than an omission: the directory the pointer selects is inside that container's own attested
image, every file in it is synthetic and carries the header, and the component that *acts* on what
it reads — `node` — is the one that refuses to start on a pack it cannot verify. The worst a forged
pointer achieves is serving one attested synthetic corpus instead of another.

The synthetic corpus travels **in the `records-mcp` image**, not in a volume: it
is synthetic by construction, every file carries a `SYNTHETIC DATA` header, and
putting it in the image means the deployment digest covers the notes as well as
the code — which is what lets the recording say the data on screen is the data in
the attested workload.

## 9. What this does not do

- **The vocabulary is not yet in the signed policy set.** Architecture 5.1 says
  every enum is drawn from the policy set's vocabulary, and the egress gateway
  takes one; the Cedar schema types `purpose` as `String` and has no place for
  criterion ids or their values, so there is nothing in `policies/<org>/` to read
  them out of today. `apps/node/src/agent/vocabulary.ts` holds them as a committed
  constant — part of the image, covered by the digest, not settable by a Secret —
  and the attribute classes are already read from the organization's signed entity
  set. Moving the rest into a `vocabulary.json` under the officer's signature is a
  follow-up.
- **The Clinic does not yet send the `LabRequest` it drafts.** The typed decision
  and the message it implies are here (`ClinicAgentService.labRequestFor`), and
  when the decision is `answerable` the Clinic reports its own `CohortResult`; when
  it is `needs-lab` the cohort still depends on a PSI run with a laboratory, so the
  result waits. That run is SUP-1246's `PsiSessionService` and the passport chain a
  `LabRequest` carries is SUP-1247's.
- **An exchange hash has two spellings**, and stays that way in stage 3 (Q15,
  answered by the CTO). The handshake documents write `sha256/<base64url>` and the
  A2A messages write 64 hex; `hexDigest` is the crossing and `admittedSessionOf` is
  the one place a node does it.
