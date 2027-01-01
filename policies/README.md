# Policy sets and organization packs

One directory per organization. Each holds the Cedar policy set the
organization's privacy officer signs, and the **organization pack** that ships as
a Kubernetes Secret — never inside the image, and therefore never inside the
Deployment Evidence digest (ADR-003 item 7).

```
policies/<org>/
  schema.cedarschema       the Cohort namespace, byte-identical in every set
  boundary.cedar           the policies, each with an @id("...") annotation
  entities.json            organization, datasets, attribute classes, approved peers
  policy-set.json          version, author, approvedBy, approvedAt, cedarLangVersion,
                           mappingVersion, every file with its digest, and the meaningHash
  policy-set.sig           JWS (ES256) by the privacy officer over JCS(policy-set.json)
  pack.json                the organization pack: one `trust` section with the pinned
                           roots, the approved peers, the approved digests and the
                           boundary configuration, under one officer signature
  officer-key.demo.json    the fictional officer's private key — DEMONSTRATION ONLY
```

## One pack, one signature, two readers

`pack.json` is a single signed object. `TrustStore`
(`@cohort-agent/peer-attestation`, SUP-1242) reads `trust.roots`, `trust.peers`
and `trust.approvedDigests` out of it and verifies the officer's signature over
the whole `trust` section; the node then reads `trust.boundary` — the role, its
own evidence digest, the dataset pointer and the passport scope — out of the
same verified object. The boundary half lives *inside* `trust` on purpose: there
is one signature and no second one to keep in step, so a pack cannot be
half-approved.

The node's own evidence digest is in the pack rather than in the environment
because an environment value in the Deployment spec is part of what that digest
covers. The hostname is in the environment, where the chart renders it and
`evidence.exclude` keeps it out of the digest (ADR-007 item 5).

**`trust.roots` is empty in every committed pack.** A pinned root is a
certificate a human verified a TEE quote for against a live control plane
(`cohort-agent policy pin-root`), so a template cannot carry one — a root here
would be a certificate nobody checked. The recording packs get theirs in
SUP-1251; the end-to-end suite builds them from the fixtures it stands up and
re-signs with the committed demonstration officer key.

The evidence digests are placeholders derived from a label that says what they
are. A real one can only be read from a real deployment (ADR-007, consequences).

## The digests and the entity store are one fact, twice

A Cedar principal is `Cohort::Agent::"spiffe://<trust domain>/cohort-agent/node/<first
12 hex of the deployment digest>"`, so `entities.json` and `trust.approvedDigests`
are two statements about the same version and have to agree. A re-pinned listing
moves the second and leaves the first: the pack still verifies, the node still
starts, the four checks still pass, and then every exchange is refused at the Cedar
pre-check as a principal nobody described. That is SUP-1417, and it cost the
recording stand an evening on listing `0.2.1`.

So **a new measured digest means a regenerated and re-signed entity store**, for
every organization that approves it. Two checks hold the pair together:
`tools/make-pack.mjs` refuses to assemble a pack whose entity store does not name
the agent of every peer version the spec approves, and the node refuses to start
when the set in force does not name its own agent — the first where somebody can
still regenerate the file, the second because there is no degraded mode to leave it
in. Both ask the same question through `missingAgentEntities`, so there is one
answer to it and not two.

An organization's own entry in `approvedDigests` is deliberately not checked: it is
about nobody, and Laboratory C's pack approves a version it does not run so that the
refusal can be demonstrated.

## A deployed pack is not publishable as it stands

A deployment with a model dependency gets two things its template has not.
`trust.model`, inside the signed section: the Confidential Router's base path,
model name and sampling settings — the reproducibility claim, which is published
on purpose. And `credentials.modelApiKey`, an **unsigned top-level sibling** of
`trust`: the Router API key, which travels in the pack and nowhere else
(architecture 1, ADR-004 item 6). The key is outside the signature because the
signed section is copied verbatim into the node's session bundle and published
with the recording, and `verify` re-checks the officer's signature over those
bytes — so a credential in there is one nothing downstream may strip (SUP-1296).

A recording publishes the packs its clouds were deployed with, so that `verify`
has the per-cloud roots; what it publishes is the **anchor pack**, which is the
deployed pack minus `credentials`. `loadTrustAnchor` refuses one that still
carries it, by name (`recordings/README.md`, SUP-1295).

## Two hashes, two jobs

The officer signs the **file manifest**, because a human should sign what they
read. The value that travels in handshakes, passports and receipts is the
**meaning hash**: SHA-256 over JCS of Cedar's own policy AST, the schema JSON and
the Cedar language version (architecture 4.5). Formatting, comments and line
endings do not move the meaning hash; any change in meaning always does. A
reformatted file *does* break the file manifest, and that is the officer's cue to
read the change and approve it again.

For the same reason `policies/` is excluded from Biome in `biome.json`: a
formatter that rewrote a signed file would invalidate a human signature as a side
effect of a lint run.

## The five organizations

| Organization | Boundary | In the storyboard |
|---|---|---|
| `pharma` | admits from a sample of 10 | the sponsor, delegates a passport with `kMax: 20` |
| `clinic` | admits from a sample of 10 | holds `clinic-records`, asks the laboratories |
| `lab-a` | admits from a sample of 10 | **ADMITTED** |
| `lab-b` | admits from a sample of **50** | **DECLINED** — no intersection with the passport ceiling |
| `lab-c` | admits from a sample of 10 | **BLOCKED** — honest policies, a digest nobody approved |

Lab C's policy set is identical in meaning to Lab A's, and a test asserts it. Lab
C is refused because of the **listing version it runs**, not because of its
boundary: that is the point of the scene, and the policy sets have to say so.

Peer agents in `entities.json` are derived from the digests the pack
**approves**, never from what a peer runs. A principal whose deployment digest
nobody approved is therefore not an entity either, so the engine refuses it as
`principal-missing` for the same reason attestation blocks it — the two refusals
read the same list.

## Signing and checking

```bash
pnpm nx run @cohort-agent/boundary:build
node packages/boundary/dist/cli/main.js check policies/clinic --pack policies/clinic/pack.json
node packages/boundary/dist/cli/main.js sign policies/clinic \
  --key policies/clinic/officer-key.demo.json --organization clinic \
  --version 0.1.0 --author '...' --approved-by '...' --approved-at 2026-12-27T00:00:00.000Z
```

`sign` refuses a policy set that does not load, so an officer cannot approve a
boundary the engine would reject at start-up. ECDSA signatures are randomised, so
re-signing an unchanged manifest produces different bytes: only re-sign when the
manifest actually changed.

`tools/make-demo-policies.mjs` regenerates the policies, the entity stores and the
packs byte for byte — everything but the signatures and the officer keys — so the
five organizations cannot drift apart by hand.

## The officer keys are fictional

`officer-key.demo.json` is a demonstration key for a privacy officer who does not
exist, and its `kid` is the RFC 7638 thumbprint of the key it labels, as every
key id in this repository is. A real organizational PKI for officer signatures is
out of scope (ADR-008).

**The recording packs must be signed with officer keys generated for the
recording and never committed** (SUP-1251): a signature on screen that anybody
can reproduce from this repository proves nothing.
