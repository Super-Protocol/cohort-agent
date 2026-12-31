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
`CohortDriverService`, on the mandate the pack already carries. It waits until its own gate and the
gate of each organization the brief names serve `/.well-known/cohort-agent/identity.json` (a
deployment that is not serving yet is a retry, not a failure), attests the peer, evaluates its own
proposal against its own boundary, handshakes, and on ADMITTED sends the criteria.

That path and not `/.well-known/swarm-evidence`, which is where the probe started and what SUP-1279
was filed on: the evidence path is answered by the **platform ingress in front of the application**,
so it keeps answering while the cluster space is unpublished and while nothing is serving behind it.
On `cohort-dev` a peer answered evidence 200 and `identity.json` 404 in the same second and the act
BLOCKED at `attestation.identity`. `identity.json` is this application's own document, served out of
keys that never leave `node`, so the ingress cannot answer it — which makes it the fact "this host
can be handshaked with".

A probe can only be true of a moment, so the same window covers the handshake: a refusal whose
reason is one of `ENVIRONMENT_REASONS` — a connection refused, a well-known path not being served,
evidence the platform has not re-signed since the space was published again — is asked again until
the window runs out, with the channel discarded between attempts so each one re-pins. Everything
else is the peer's own answer and stays final on the first one: a DECLINED from either boundary
engine, a digest the officer has not approved, an identity document that does not verify, a rotated
TLS leaf, evidence dated in the future. Without this a node that lost the publication race was idle
for the life of its Pod — `openingAct` walks the brief's peers once and nothing re-arms it — and the
only way to restart that Pod was a marketplace round trip that re-rolled the same dice.

`evidence.stale` is in that set because the platform's re-signing loop pauses while a cluster space
is unpublished and resumes a few seconds after it is published again, so a space that has just been
published serves, for that moment, the bundle it last issued before going dark. On `cohort-dev` that
was `bundle age 380159ms exceeds maxBundleAge=300000ms` — to the second the length of the unpublish
— and the bundle was fresh again within ~30 s (SUP-1281). The same code arrives from the other
direction when the callee's gate refuses *us* for a bundle we served while still waking up, and one
retry cures that too.

The window is still a window: past `COHORT_DRIVER_TIMEOUT_MS` the act reports `readiness` or the
last refusal and nothing re-arms it, because a handshake that polled a peer forever would turn a
boundary decision into a poll and would keep a misconfigured pair looking busy. What the detail
carries is what the probe last saw on each host it is waiting for — a 403 or a redirect on the
identity path is an auth proxy in front of a document the chart excludes from one, and it does not
resolve itself.

**Every** handshake a node makes is asked again on those terms, not only the opening act's. The two
made mid-arc — a laboratory leg, and the session a `CohortResult` travels back over — used to take
the first refusal as final, and on `cohort-dev` that cost two takes in one half-hour window: the
Clinic reached a conclusion, the sponsor's gate refused the result's own handshake at
`attestation.tls-pin` because *its* verifier could not read the Clinic's evidence, and the Clinic
sat on `psi: done` with nothing to show for ten minutes and then fifteen (SUP-1285). The endpoint in
the message was the Clinic's own and answered 200 from outside the cluster throughout — the
environment's answer exactly, and what `ENVIRONMENT_REASONS` is for. The only thing that moved it
was restarting the sponsor so a fresh `CohortCriteria` arrived, which is the opening act's retry
standing in for the one the arc did not have.

The mid-arc window is `COHORT_DRIVER_EXCHANGE_TIMEOUT_MS`, two minutes by default rather than the
opening act's half hour: by then every deployment of the arc has been handshaked at least once, so
what is being waited out is a transient inside the cluster and not a human publishing a space — and
something *is* waiting on this one, which is the next laboratory of the pack and a sponsor's screen
that shows nothing until the result arrives. Every laboratory of the pack gets that window, and not
only the ones asked before another has admitted the exchange: the handshakes all run ahead of the
data leg (SUP-1277), so while the pass is on there is no result for a retry to delay, and each
outcome in it is both a scene of the recording and a candidate for the leg — which falls to the next
ADMITTED laboratory if the first does not complete its run. The pass is bounded by one window per
peer, which is what the opening act spends on a pack of the same size.

The data leg has no window of its own, because nothing in it is a handshake: a `LabRequest` or a
`PsiRound` that does not get through over an already admitted session is that laboratory not
answering, and the leg moves to the next one that admitted the exchange.

Nobody then waits on the agent. A `CohortCriteria` is acknowledged as soon as it is validated and
bound, and the reading happens off the request: a run is one planning call plus a model call per
note, and the caller is on a pinned channel whose headers timeout is 15 s. The answer
travels as a message of its own, over a session the Clinic opens in the other direction — the same
path it uses to reach a laboratory. `SessionStateService.settled` is what a dashboard or a suite
waits on instead, and a run that fails is logged against the exchange it belongs to rather than
becoming an unhandled rejection.

Binding is the other half of accepting early. The caller host and the session id come from the
gate's envelope, the exchange hash from the message, and all three are compared against the
agreement the responder recorded when its own engine permitted it (`AdmittedExchangeStore`). An
exchange hash names a proposal and not a peer: without the binding, any admitted organization could
make the Clinic read 120 notes and spend a model call on each of them for an exchange it never
agreed to,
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
  N->>M: list_cohort_candidates (the whole corpus, or narrowed above the tool limit)
  N->>M: read_note × candidates
  N->>R: extract (one note)
  R-->>N: typed finding for that note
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
| The model | Confidential Router | What a note *says* — a member of a closed vocabulary, or the number the note states where that criterion's values are bands over one — and which terms would find a fact in prose. |
| `ClinicAgentService` | `apps/node/src/agent` | Everything else: which band a stated number falls in, what counts, what each criterion removed, which attribute class nobody reported, and therefore whether a laboratory is needed. |

That split is the answer to "can an agent be trusted at a privacy boundary". The
model reads prose and reports vocabulary members; **the decision is computed**
(`apps/node/src/agent/cohort.ts`), so a reviewer can check it and a test can pin
it down. A completion that does not parse, names a value outside a criterion's
domain, or reports on a note that was not in the batch is dropped and counted —
it never becomes a cohort member quietly.

The line between the two is drawn at **arithmetic**, and SUP-1278 is why it is
drawn there and not a step later. `age.band`'s values are bands over an age and
the note states the age as a number, so asking the Router for the band asked it to
read 53 out of a note *and* put 53 in a band — and the band is the part it got
wrong: 53 came back as `55-64`, 42 as `45-54`, 63 as `65-74`, consistently enough
to move the cohort and never the same way twice. The model is asked for the number
now, and `normaliseValue` (`apps/node/src/agent/vocabulary.ts`) derives the band.
A number no band covers answers `null` — a fact the request's vocabulary cannot
express is a non-match, not an answer this node refuses.

## 3. The MCP server

`records-mcp` registers exactly the three tools architecture 5.3 names, each
annotated `readOnlyHint` and `destructiveHint: false`:

- `search_notes({ terms, limit })` — every note line containing one of the terms,
  with the note reference and the line number.
- `read_note({ noteId })` — one note in full. The only tool that returns a whole
  record.
- `list_cohort_candidates({ terms, limit })` — the notes mentioning at least one
  term, plus `noteCount` for the whole corpus and `truncated` when the limit cut
  the list. **An empty term list narrows by nothing and answers with every note**, which is what
  the agent asks for once it knows the corpus fits inside one answer (SUP-1280); `search_notes`
  still requires a term, because its answer is lines around a needle. `noteCount` is what coverage is reported against, so "how much did you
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

The endpoint, the model name and the sampling settings start in the organization
pack's signed `trust.model` section, which is generation 0 of this organization's
settings; an officer may move the endpoint and an operator the sampling through
the operator console, and each change is a document this node signed and a receipt
it published (ADR-010 §5.2). The **API key** is in the same pack and
nowhere else — there is no listing parameter for it — but under
`credentials.modelApiKey`, an unsigned sibling of `trust` rather than a field
inside it: the signed section is archived verbatim into the session bundle and
published with the recording, so a credential in there travels with the evidence
and nothing downstream can take it out (architecture 1, ADR-007 item 6,
SUP-1296).

## 5. Determinism: what the recording's claim rests on

> the same synthetic data and criteria lead to the same "need a lab" decision
> across runs

Six things make that true, in descending order of how much work they do:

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
4. **The sampling settings are pinned and sent on every call.** From the settings
   in force — the pack's `trust.model.sampling` at generation 0, and since
   ADR-010 §5.2 whatever an operator has applied through the console on top of it,
   which is a signed generation with a `settings.applied` receipt behind it. The
   document in force is archived into the session bundle as
   `settings/<organization>.json`, so this claim is checkable against the run it is
   made about rather than against the pack the deployment started with. The
   committed values, recorded here so the number is in one place:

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

5. **An id is copied, never composed.** Every id a completion carries is either a key the request
   listed or a value named in a list printed in the same message, and the prompt says which field
   each list belongs to. The first version of these prompts put the criteria and the attribute
   classes next to each other with nothing saying which field each belonged to — and `age.band` is
   in both — and the live Router answered `criterionId` from the wrong list on every call. The
   plan's ids are now the **keys** of two objects rather than values the model restates, because a
   model asked to restate an id in a value position restated the whole criterion line
   (`"dx.primary eq c50"`). Both were measured, before and after (SUP-1278).

6. **The reading is the model's and the arithmetic is not**, and what is read is not the model's to
   narrow. The two reasons the count did not reproduce when the ids were first fixed — measured
   cohorts of 45, 45 and 46 against the corpus's own 47 — were both of that kind, and both are
   closed. `age.band` asks for the number the note states and the node derives the band (§2). And
   the narrowing the agent sends is the union of the plan's terms **and the deterministic plan's**,
   whose terms are the criterion values themselves: a plan may widen what is read and may not
   narrow it. A model plans in the phrasings a note would use — "second-line systemic therapy" —
   and this corpus states that fact eight other ways, so a plan that reads only its own phrasings
   left matching notes unread and the cohort came out short; `notesRead < notesConsidered` said a
   short read had happened but not that the count was wrong because of it.

   Consecutive live runs after that: `needs-lab` on `biomarker.x.presence`, 120 considered, 83
   read, 47 matching, nothing refused, plan source `model`, identical dropout shares.

7. **What is read, and how much goes in one prompt, are the node's too** (SUP-1280). The floor
   above stopped the count moving with the plan, but the plan still chose *which* 83 of the 120
   notes were read, and `notesRead` is on the screen the recording shows. So a corpus that fits
   inside one tool answer is **read whole** — the agent asks `list_cohort_candidates` for
   candidates with no terms at all — and the plan's narrowing, with its floor, applies above the
   limit, where it is the only thing deciding what is read.

   Reading all 120 then showed what a batch costs: ten notes in one prompt misread one to two
   therapy lines in 120, a different note on each run, which moved the cohort between 44 and 48.
   Five per call was no better; one per call was exact. The batch size is therefore
   `EXTRACTION_BATCH` in `ClinicAgentService` and no longer a field of the plan — how much goes in
   one prompt is an engineering choice, not a reading one.

   Reading all 120 one note to a prompt also broke the *presence* answer, which had been a list of
   attribute class ids: the model answered the request's own list back almost verbatim — `dx.c50`
   on all 120 notes including the 41 coded otherwise, and `biomarker.x.presence` on 83 of them, a
   class the corpus never mentions — and one live run in three decided `answerable`. Presence is
   now **one key per requested class with a boolean**, which is the same remedy the plan's ids got
   (§5): by key the model answered `dx.c50` on exactly the 79 notes that carry the code and the
   biomarker `false` on all 120. A record that leaves a requested class unanswered refuses the
   note, because coverage drawn from a question nobody answered is not coverage.

   Measured after that: **120 of 120** diagnoses, ages and therapy lines agreeing with the corpus
   over two note-by-note sweeps, and three consecutive full runs of the live suite at `needs-lab`,
   120 read, nothing refused and exactly **47**. The live suite asserts the count
   (`matchingCount === 47`), `notesRefused === 0` and `notesRead === notesConsidered`.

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
3. **Read, never compute.** Where a criterion's values are bands over a number a
   note states, the prompt asks for the number and the node derives the band (§2,
   §5 point 6). Reading 53 out of a note is what a model is for; deciding that 53
   is `45-54` is not, and it was the whole of the residual error in the count.

## 7. The guardrail

The agent's free-text reasoning never reaches the egress gateway. That holds
structurally, in three layers, and each is tested:

- **An answer about a criterion nobody asked about is refused, not trimmed.** A finding naming a
  `criterionId` this request did not send is dropped *and the note is counted as unread*. That is
  not fussiness: against the live Confidential Router the model answered every `criterionId` with
  an id from the attribute-class list, the old code kept the entry because an unknown id has no
  closed domain to check it against, every criterion then found no value, every note fell out at
  the first criterion, and the run reported a cohort of **zero** with nothing refused — a wrong
  answer that read as a healthy one (SUP-1278). A value outside a *known* criterion's domain is
  still only dropped: the id was asked for, so that is the right question answered with a wrong
  value, and the criterion simply does not match.
- **A surplus attribute class is dropped, and the note stands.** The rule above is deliberately not
  symmetric. An unasked criterion id means a criterion's answer is *missing*; an unasked attribute
  class is surplus and cannot change the coverage of a class that was asked about. Asked for
  `dx.c50`, the live Router reports `dx.c34` on a note coded C34, about one note per run — refusing
  those threw away notes that had been read correctly and made the cohort depend on their happening
  not to match. The entry is filtered out, the count of them is logged, and `notesRefused` is left
  meaning what it says, which is why the live suite can assert it is zero.
- **Presence is answered by key, not by list.** `attributeClassesPresent` is one key per requested
  class with a boolean, because a list of ids is a list the model composes — the same reason the
  plan's ids are keys. Asked for a list it answered `dx.c34` and `dx.c61` beside the requested
  `dx.c50`, and once every note was read one to a prompt it answered the request's own list almost
  verbatim (`biomarker.x.presence` on 83 notes of 120, a class the corpus never mentions). A record
  missing a requested key refuses the note (SUP-1280).
- **Coverage is a question about the dataset, not about one note.** A class is held to be recorded
  when at least a twentieth of the notes read report it (`coverageFloor`). With `notesReporting > 0`
  a single note of 120 claiming a class the corpus never mentions flipped `needs-lab` to
  `answerable`, and the decision flapped across identical live runs.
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

## 7a. The rails beside the guardrail

Everything in section 7 is a **typed** guardrail: the agent's own output is a
closed shape and the gateway refuses anything else. Since ADR-010 §8 there is a
library beside it — NeMo Guardrails, running in a `guardrails` sidecar in the same
Pod — and the two are not the same thing. The typed guardrail decides what may
leave the perimeter. The rails decide what may reach the model and what the model
may hand back.

**The call.** `RouterModelClient` sends each completion to the sidecar on
`127.0.0.1`. The sidecar runs the input rails, asks for the completion through the
node's loopback relay `POST /internal/model/complete` — which is this same client,
making the real call over the channel its evidence check pinned, with the API key
and the four sampling settings out of the signed pack — and then runs the output
rails before answering. Nothing about section 4 changes: the sidecar holds no key,
knows no hostname and has no channel, and the relay accepts messages and nothing
else, so a rails configuration cannot change how the model is sampled. The
configuration runs in NeMo's `passthrough` mode, so the prompts of section 6 reach
the Router byte for byte.

**The relay is open only while the node is waiting on a completion it started
itself.** Between model calls it answers 503 to anything in the Pod. A loopback
port that proxied the Router on demand would be a way around every check in
section 4 for whatever shares this network namespace.

**What the rails are.** They ship in the organization pack under `guardrails`,
mounted read-only into the sidecar, and `trust.model.guardrails {version,
configHash}` is inside the officer's signature. The node recomputes the hash of
the mounted directory at start-up and **refuses to start** when it differs, as it
refuses a policy set whose files do not match its manifest. The committed set is
two regular expressions, one per direction, that stop a prompt or a completion
carrying a direct identifier: local, deterministic, and costing no second model
call. A deployment whose pack signs no rails runs none and says so — the facts are
`null`, no chip appears, and `verify` states that the bundle names no rails.

The node decides the outcome from both sides of the pass and not from the
library's log: a completion counts as `passed` only when some call to the relay
carried exactly the messages the node built *and* the answer is one the Router
produced. A rails configuration that rewrote the prompt, or an output rail that
rewrote the answer, is `altered` — the span then still names a real prompt hash
and a real completion hash, and says that they are not what was asked.

**What a run records.** `agent.model.call` carries `guardrails.version`,
`guardrails.config_hash`, `guardrails.input_rails`, `guardrails.output_rails` and
`guardrails.outcome: passed | blocked | altered` — ids, a hash and an enum, and
never a rail's reason or the text it looked at. A `blocked` call names the prompt
it was asked with and no completion, because there was none; the agent treats it
as it treats a refused note, so the count comes back short and `notesRefused` says
by how much rather than a batch quietly vanishing. A sidecar that cannot be
reached, times out, or answers without the rails log is an **error** of the model
step and never a conclusion.

**What the rails are not.** They do not make the model safe and they do not bound
what a sequence of answers reveals — that is the k-threshold and the count bands
(ADR-004, ADR-006). The honest sentence about them is "input and output rails ran
under configuration `<hash12>`", and it is honest only because the hash is signed
and `verify` can re-state it.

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
| `COHORT_DRIVER_AUTOSTART`, `COHORT_DRIVER_INTERVAL_MS`, `COHORT_DRIVER_TIMEOUT_MS` | `node` | Whether the opening act starts itself, and how it waits. The timeout bounds the readiness probe **and** the handshake retries — one window per peer, half an hour by default — and nothing re-arms the act past it, so a recording that publishes its spaces over a longer stretch than that raises it. |
| `COHORT_GUARDRAILS_DIR`, `COHORT_GUARDRAILS_URL` | `node` | Where the rails configuration was mounted and where the sidecar answers — `/etc/cohort/guardrails` and `http://127.0.0.1:8083`, the same everywhere. A pair: either both or neither, and the URL must be `http` on loopback. With neither, the node runs no rails; with both and a pack that signs none, it logs that it is running none; with a pack that signs rails and neither, it refuses to start (ADR-010 §8). |
| `GUARDRAILS_PORT`, `COHORT_GUARDRAILS_DIR`, `COHORT_NODE_RELAY_URL` | `guardrails` | Where it listens (127.0.0.1 only), the configuration it serves, and the one address it may call — the node's `POST /internal/model/complete`. Refused at start-up if it is not `http` on loopback. |
| `NEMO_GUARDRAILS_NO_USAGE_STATS`, `DO_NOT_TRACK` | `guardrails` | Both `1`, in the image and in the Pod spec. NeMo Guardrails reports adoption events and a heartbeat to NVIDIA unless opted out, and a container inside a confidential perimeter reports nothing anywhere. |
| `COHORT_DRIVER_EXCHANGE_TIMEOUT_MS` | `node` | The same window for a handshake made mid-arc — the laboratory leg and the session a `CohortResult` travels back over — at the same interval. Two minutes by default: every deployment of the arc has been handshaked once by then, so this waits out a transient inside the cluster rather than a human publishing a space, and a laboratory of the pack and a sponsor's screen are both waiting on it (SUP-1285). |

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
