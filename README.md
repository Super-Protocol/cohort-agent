# Cohort Agent

Reference application for cross-organization AI-agent collaboration on Super Swarm.

Licensed under the Apache License 2.0 (see `LICENSE`). The repository is private until stage 4
of SUP-1237 and goes public together with its container images (decision SUP-1260,
2026-12-27).

## What it is

One application, deployed by each organization into its own Swarm cloud, that lets
autonomous agents of independent organizations collaborate inside human-defined,
cryptographically enforced boundaries. The showcase case is clinical cohort feasibility
between a pharmaceutical company, a clinic and three laboratories.

The platform (Super Swarm) provides hardware attestation, Deployment Evidence and the
marketplace. The application provides peer attestation in both directions, declarative
boundaries in Cedar with OpenID AuthZEN request shapes, a deterministic egress gateway for
typed A2A messages, a task-bound agent passport, Private Set Intersection, a local agent
over unstructured notes through MCP, and signed OpenTelemetry receipts with a `verify` CLI.

## The three outcomes

Two nodes that have never met establish a session, and the session ends in exactly one of
three outcomes, each of them explainable from the receipts alone:

| Outcome | Decided by | What the peer got |
|---|---|---|
| `ADMITTED` | Evidence valid, digest approved, the presented passport chain verifies, both Cedar engines permit the same canonical request | A session scoped to the passport it presented |
| `DECLINED` | Both sides attested, Cedar on at least one side yields no permit for the proposal and for the one counter-proposal | The exchange request, no data |
| `BLOCKED` | Evidence invalid, digest not approved, or a passport chain this node will not accept — forged, widened, expired or unbound | Handshake metadata only — no application bytes after the verdict |

A fourth result, `ERROR`, exists for a failed pre-check or a failed engine. It is never
rendered as a boundary decision: a configuration bug must not look like a privacy decision
(ADR-003 item 4).

## Layout

```
apps/        node, gate, records-mcp, dashboard, verify
packages/    peer-attestation, boundary, egress, passport, receipts, psi, schemas,
             vendor/swarm-attestation
policies/    one signed Cedar policy set per organization
data/        synthetic notes and laboratory identifier sets, marked as synthetic
listing/     the marketplace listing, the Helm chart, the Lab C version
docs/        architecture.md and one ADR per decision
spikes/      the stage-1 spikes, kept for the record
```

## Build

Node 22 LTS, pnpm workspaces with Nx, TypeScript strict, ESM, Biome, vitest.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

`CONTRIBUTING.md` has the conventions, the branch and review rules and the image build.

## Try the three outcomes

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm nx run @cohort-agent/node:test
```

`apps/node/src/__tests__/three-peers.e2e.spec.ts` stands five nodes up in one process — each a
real `gate` and a real `node` behind a TLS front — with the committed organization packs and
the committed, officer-signed policy sets, and the Clinic puts the same proposal to three
laboratories. The only fixture under them is the platform's Deployment Evidence, which is
signed by a cloud's PKI against a hardware quote and cannot be produced locally; the pinned
channel, the evidence and identity checks, the nonce, the ES256 handshake proof, both Cedar
engines and the receipts are the real thing.

## Try the local agent

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm nx run @cohort-agent/node:test -- --run src/__tests__/cohort-agent.e2e.spec.ts
```

Pharma asks, the Clinic reads its own 120 synthetic discharge notes through the real MCP server,
and the Clinic decides that biomarker X is not in those records and a laboratory is needed — the
hinge of the storyboard's second scene. The one stand-in is the model, because a test cannot
predict a language model's prose; the planning, the tool loop, the counting and the decision are
the real code, and `apps/node/src/agent/__tests__/live-router.spec.ts` runs the same agent
against the live Confidential Router when it is given an endpoint and a key.

## Verify it yourself

Everything a session claims is in a receipt bundle, and the bundle checks out without us. Each
node publishes its own part, unauthenticated, at
`https://<hostname>/.well-known/cohort-agent/receipts/<session-id>/`, so a sceptic needs the five
hostnames and nothing else — no account, no key, no access to any cloud.

```bash
pnpm install --frozen-lockfile
pnpm build

# Assemble the five parts of a live session and check them.
node apps/verify/dist/cli.js verify --from \
  pharma.conf-apps.superprotocol.dev,clinic.conf-apps.superprotocol.dev,\
lab-a.conf-apps.superprotocol.dev,lab-b.conf-apps.superprotocol.dev,lab-c.conf-apps.superprotocol.dev

# Or check a bundle somebody handed you, offline, after the deployments are gone.
node apps/verify/dist/cli.js verify recordings/<date>/<session-id>
```

The officer keys and pinned roots every bundle is held to come from **this repository**, not from
the bundle: `--trust` defaults to `policies/`, which is what you just cloned and what the `verify`
image carries. A recording commits the packs its clouds were deployed with beside it, and
`--trust recordings/<date>/anchor` points at those.

```
VERIFIED
✓ manifest covers 124 file(s) of session s-cohort-20261231
✓ clinic (clinic.conf-apps.superprotocol.dev): evidence 45ef61b52212… approved by pharma for cloud
  build build-523-release, signer quote/tdx-azure/hardware-bound
✓ clinic: 282 span signature(s) verify with receipt key uFcrAWSSbeRg…, bound to evidence
  45ef61b52212… on clinic.conf-apps.superprotocol.dev
✓ Cedar decisions replayed: 12 of 12 reproduced from the archived requests and entity sets
✓ task cc5b337c1ee15183: 2 link(s), depth 1, scope k≥10..20 width≥20, monotone
✓ clinic: ecdh-psi-p256 run 3cd5d2f6037c3e51, result hash matches the CohortResult provenance
✓ clinic -> lab-a.conf-apps.superprotocol.dev: ADMITTED at boundary.admitted — Permitted by
  clinic-aggregates.
✓ clinic -> lab-b.conf-apps.superprotocol.dev: DECLINED at boundary.responder — No boundary policy
  permits the proposed exchange.
✓ clinic -> lab-c.conf-apps.superprotocol.dev: BLOCKED at attestation.digest — digest.not-approved
! model endpoint signer: not-hardware-bound — the hardware-bound requirement is waived for the
  Confidential Router only
  5 node(s), offline re-check against policies/, 0.9 s
```

`--verbose` prints every one of the hundreds of individual checks instead of the digest above;
`--json` prints the whole report, every finding of every step, plus the same lines classified for
a machine. The exit code is the verdict: `0` VERIFIED, `1` FAILED, `3` INCOMPLETE, and `2` for a
command that could not run at all.

Three things about that output are the point.

**There are three verdicts, and a `!` line is not one of them.** `✓` is a check that ran and holds,
`×` is something wrong with the bundle, `!` is a clause this run could not reach. **NOT VERIFIED**
(exit 1) means something was checked and came out wrong. **INCOMPLETE** (exit 3) means nothing is
wrong and the bundle did not bring everything it has to: a participant with no spans file, an
organization with no signed trust section, an evidence bundle for a node that took part in an
admitted session, the archived request behind a Cedar decision. A stripped bundle and a tampered one
are different accusations and read differently; both are nonzero. **VERIFIED** (exit 0) means every
required part is there and every check over it holds — with a `!` section naming what no bundle can
carry: the pinned roots' TCB status, the revocation lists, Super Protocol's measurement registry and
Microsoft Azure Attestation (`--collateral` turns those on; they are a dependency of the attestation
library, SUP-1268), and the Confidential Router's evidence signer, which is not bound to measured
hardware and whose waiver is printed rather than hidden (ADR-001 item 6).

**The anchor is this repository, not the bundle.** A trust section carries the officer *public* key
it was signed with, so a pack, an officer key, a pinned root and a set of evidence bundles all
produced by one party verify against each other and prove nothing. So for every organization in the
bundle, the officer key id and JWK have to be the ones `policies/` publishes, and every root its
officer pinned has to be published there for the same cloud; `verify` refuses to start with no
anchor at all. A forger can copy a public officer key — it cannot sign a trust section with one.
The session window is taken from the signed span timestamps for the same reason: the manifest is not
signed, and a reader who could widen it could make any evidence fresh and any passport unexpired.

**Nothing goes to the network.** The evidence is replayed from what the session archived, not
re-fetched: a second observation of a host that is allowed to change between the two is the gap
peer attestation exists to close, and after the deployments are gone there is nothing to fetch
anyway.

What it checks, in order, is ADR-006 decision 6: the manifest against the directory; every node's
Deployment Evidence against the pinned roots, the stored TLS leaf and the approved digests; each
`identity.json` against its own receipt key and against another node's signed observation of it;
every span signature over `{resource, scope, span}`; every Cedar decision, replayed with
cedar-wasm from the archived request and entity set against the policy set whose meaning hash the
receipt names; every passport chain and its narrowing; every message that crossed a boundary,
against its schema and against the `k` and width the handshake admitted; the PSI result hash
against the `CohortResult` provenance; the model endpoint; and the outcome of every peer the packs
approve, with its reason.

One recorded session is one session id: set `sessionId` in the chart's values once for the whole
recording, or the parts cannot be merged.

## Documents

- `docs/architecture.md` — the architecture design document.
- `docs/local-agent.md` — the local agent: MCP, the model dependency, determinism, guardrails.
- `docs/adr/` — one architecture decision record per decision.

## Status

Stage 3 of SUP-1237. Done: the workspace, peer attestation and the inbound gate (SUP-1242), the
egress gateway and signed receipts (SUP-1244), the Cedar boundary engine and the handshake
(SUP-1243), the agent passport with scope-narrowing delegation (SUP-1247, `packages/passport`),
private set intersection between admitted nodes (SUP-1246, `packages/psi`), the first-cut Helm
chart (SUP-1269), the demo dashboard on live node state (SUP-1249), where a node publishes a
public status its gate serves and a session document its own screen reads, and the synthetic
corpus, the MCP server and the local agent over it (SUP-1248), and the `verify` CLI over a receipt
bundle with each node publishing its own part of it (SUP-1250). The recorded session, the pitch cut
and the marketplace listing are the rest of stage 4; each directory carries a README naming the
issue that fills it.
