# Write your own policy bundle

Produce the two documents a Cohort Agent node needs: the **Cedar policy set**
your privacy officer signs, and the **organization pack** that carries it into a
deployment. You need a clone of this repository, Node 22 and pnpm.

This page describes `main` at `7e5dd0a`.

## Two paths, and this page is the first one

Since the operator console there are two ways a boundary changes, and they are
not alternatives: one is the anchor of the other.

- **Here, out of band.** The officer signs the policy set and the pack with their
  own key, and the deployment is rolled onto it. That set is **generation 0** —
  the origin of every chain, the one document a verifier holds every later
  generation against, and the only way to change which officer key or which
  identity provider an organization answers to.
- **Through the console, at runtime.** An officer signed in through the
  organization's identity provider edits the sentence and applies it; the node
  signs the new set inside the enclave and records the change
  ([Operate your organization](operate-your-organization.md)). That is the
  day-to-day path, and it can only ever move forward from the set signed here.

So this page is still where an organization starts, where it goes when it needs
a rule the console cannot express, and where it goes to recover. A deployment whose
pack names no identity provider has this page and nothing else.

One organization is one directory. The five under
[`policies/`](../policies/README.md) are the demonstration organizations; copy
one and work from it.

```text
policies/<organization>/
  schema.cedarschema       the Cohort namespace, byte-identical in every set
  boundary.cedar           the policies, each with @id and @summary
  entities.json            the organization, its datasets, attribute classes and approved peers
  policy-set.json          the file manifest and the meaning hash
  policy-set.sig           JWS (ES256) by the privacy officer over JCS(policy-set.json)
  pack.json                the organization pack
```

Build the two tools once:

```bash
pnpm install --frozen-lockfile
pnpm nx run @cohort-agent/boundary:build
pnpm nx run @cohort-agent/verify:build
pnpm nx run @cohort-agent/peer-attestation:build
```

## 1. Keep the schema byte-identical

[`schema.cedarschema`](../policies/clinic/schema.cedarschema) declares the
`Cohort` namespace: the entity types, the three actions `Exchange`, `RunPsi` and
`Delegate`, and the one context type `ExchangeContext`. Every organization
carries the same bytes, so the officer signs the schema their policies were
written against. Do not edit it per organization.

Entities are slow-changing facts about your own organization and the peers you
approve. The exchange request is the Cedar request **context**, not an entity:
it is per handshake, it is hashed, and it is archived in the session bundle.

## 2. Write the policies

Each policy carries two annotations. `@id` is the name that appears in the
handshake diagnostics, in the receipts and in the `verify` report. `@summary` is
the officer's own reading of the rule and is the line a screen renders. Both are
part of the Cedar AST, so they travel under the same meaning hash as the rule.

Two policies belong in every set, whatever else you write:

```cedar
@id("within-passport-ceiling")
@summary("Never act above the maximum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize > context.passportKMax };

@id("within-passport-floor")
@summary("Never act below the minimum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };
```

Without them the passport ceiling would be a check outside Cedar, and "the
engine returned no matching permit" would be false for the counter-proposal leg
— which `verify` replays
([ADR-003](adr/ADR-003-boundary-model.md) item 5).

Running the private set intersection is its own action. A set that permits
`Exchange` and not `RunPsi` admits the exchange and refuses the run, which is
`DECLINED` with no round emitted. [`policies/clinic/boundary.cedar`](../policies/clinic/boundary.cedar)
shows both, under one floor and one list of attribute classes.

**A policy set that never dereferences `principal` allows an unknown
principal.** A principal absent from the entity store evaluates as an entity
with no attributes, so absence is not refusal. This is why peer agents go in
`entities.json`, derived from the digests the pack **approves** — never from what
a peer says it runs. A principal nobody approved is not an entity either, so the
engine refuses it as `principal-missing` for the same reason attestation blocks
it, and the two refusals read the same list.

## 3. Check it before anybody signs it

```console
$ node packages/boundary/dist/cli/main.js check policies/clinic --pack policies/clinic/pack.json
policy set   policies/clinic
organization clinic
version      0.2.0
policies     clinic-aggregates, clinic-no-free-text, clinic-no-raw-records, clinic-psi-run, within-passport-ceiling, within-passport-floor
meaningHash  sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI
approved by  clinic privacy officer (demonstration) (nm3Ipl8QP7XGlC154zumfYc9P3gTLU-wkOUqIKSfD_A) at 2026-12-28T00:00:00.000Z
cedar        language 4.7, engine 4.16.0, mapping 1
```

Exit code 0. This is what a node does at start-up, run from a terminal: it loads
the set, verifies the officer's signature with the key in the pack, and prints
what it found.

## 4. Sign it

```console
$ node packages/boundary/dist/cli/main.js sign policies/clinic \
    --key <officer-key.json> --organization clinic --version 0.3.0 \
    --author "..." --approved-by "..." --approved-at 2026-12-28T00:00:00.000Z
signed policies/clinic
  meaningHash sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI
  officer     nm3Ipl8QP7XGlC154zumfYc9P3gTLU-wkOUqIKSfD_A
```

`sign` refuses a set that does not load, so an officer cannot approve a boundary
the engine would reject at start-up. ECDSA signatures are randomised, so
re-signing an unchanged manifest produces different bytes — re-sign only when
the manifest actually changed.

The officer key is a private key. The ones committed here are
`officer-key.demo.json`, for a privacy officer who does not exist, and a real
deployment must not use them: a signature anybody can reproduce from a public
repository proves nothing. Every key id in this repository is the RFC 7638
thumbprint of the key it labels, and the tools check that.

### Two hashes, two jobs

The officer signs the **file manifest**, because a human should sign what they
read. The value that travels in handshakes, passports and receipts is the
**meaning hash**: SHA-256 over JCS of Cedar's own policy AST, the schema JSON
and the Cedar language version.

The difference is measurable. Append a comment to a signed `boundary.cedar` and
`check` fails:

```text
BoundaryError: policy-set.json does not describe <directory>
```

Exit code 1 — the officer's cue to read the change and approve it again. Re-sign
that same file and the meaning hash is unchanged,
`sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI`, because a comment changes
no meaning. A change in meaning always moves it.

For the same reason `policies/` is excluded from Biome in
[`biome.json`](../biome.json): a formatter that rewrote a signed file would
invalidate a human signature as a side effect of a lint run.

## 5. Pin the cloud roots you trust

A pinned root is a certificate a human verified a TEE quote for against a live
control plane. No template can carry one, and nothing assembles one on your
behalf.

```console
$ node apps/verify/dist/cli.js policy pin-root release.swarm.superprotocol.dev \
    --cloud release --operator <you> --out roots/release.json
fetched evidence from release.swarm.superprotocol.dev over a channel pinned to sha256/BkdewwSO5MTAfdij2r9K8l35z6g060GwwbECkyUiuIw
chain, JWS, freshness and channel binding verified (observed binding)
evidence signer: quote, hardware-bound
root TEE quote: TEE_EVIDENCE_TYPE_INTEL_TDX_QEMU
policy: quoteIntegrity=true, certChainRevocation=true, tdxTcbStatus=true, qeTcbStatus=true, mrEnclaveTrusted=true, reportDataBinding=true, networkTypeTrusted=true
network type: trusted
measurement: 8208ece76e1434893ca75f38d7bdeb6e468ac17e320cc383ac72c8edcba60068
written to roots/release.json; it does nothing until the privacy officer signs the pack
PINNED CN=Super Swarm Root CA, C=US, ST=NY, L=New York, O=SuperProtocol, OU=IT (sha256/8wm98ZCTDyzitnkqKuR7cjTtDZJG8xkuGFkGzY5rSMM) for cloud release
```

Exit code 0. The file it writes carries the certificate, its fingerprint, the
quote verdict with every clause, who pinned it and when. It changes nothing
until the officer signs a pack containing it.

**A pin needs every clause.** `--offline` is a dry run that checks the quote's
integrity and its binding to the root's key without reaching Intel's collateral,
the measurement registry or Microsoft Azure Attestation. Those clauses are then
reported as not evaluated, and the root is refused rather than pinned:

```text
policy: quoteIntegrity=true, certChainRevocation=not-evaluated, tdxTcbStatus=not-evaluated, qeTcbStatus=not-evaluated, mrEnclaveTrusted=not-evaluated, reportDataBinding=true, networkTypeTrusted=true
REFUSED: the root certificate did not pass every check and must not be pinned: certChainRevocation (not evaluated), tdxTcbStatus (not evaluated), qeTcbStatus (not evaluated), mrEnclaveTrusted (not evaluated)
```

Exit code 1. There is no trust-on-first-use and no setter: a root enters a node
only inside the signed pack.

## 6. Assemble the pack

The pack is one signed document, and it is the whole of what makes a deployment
your organization: the role, the pinned roots, the peers and code digests your
officer approved, this node's own expected evidence digest, the dataset pointer,
the passport scope, the officer's public key — and, under `policies`, the files
of the policy set the same officer signed.

Write a spec and run the assembler:

```bash
node tools/make-pack.mjs <spec.json>
```

The spec names the policy directory, the officer key, the pinned root files, the
peers, the approved digests and the boundary section; optionally a
`modelEndpoint`, a `model` and a `study`. [`tools/make-pack.mjs`](../tools/make-pack.mjs)
documents each field at the top, and it refuses the mistake it exists to catch:
a policy set still signed by the key it was committed with, inside a pack that
names another officer.

The boundary half lives *inside* `trust` on purpose. There is one signature and
no second one to keep in step, so a pack cannot be half-approved.

Two things the assembler will not do for you:

- **It will not invent a root.** A pack with no pinned root trusts no cloud, and
  it says so rather than writing one.
- **It will not guess your evidence digest.** `boundary.evidenceDigest` and the
  digests you approve for peers can only be read from real deployments. Getting
  them is step 2 of
  [Deploy your own organization](deploy-your-organization.md).

### The one field the officer does not sign

A deployment with a model dependency gets two things a template has not.
`trust.model` — the Confidential Router's base path, model name and sampling
settings — sits **inside** the signed section, because it is the reproducibility
claim and is published on purpose. The API key goes to `credentials`, an
**unsigned top-level sibling** of `trust`.

The key is outside the signature because the signed section is copied verbatim
into the node's session bundle and published with a recording, and `verify`
re-checks the officer's signature over those bytes — so a credential inside it
would be one that nothing downstream could strip. A spec keeps the key beside
the rest of the model, because that is where a human writing one looks for it;
the split happens in the assembler. The pack it writes reports
`router key  in credentials (unsigned)` and never prints the key itself.

### What else travels in `credentials`

Three fields beside the Router key, and the split is the same one: a credential
never goes under the officer's signature, because the signed section is copied
verbatim into published bundles.

| Field | What it is | Required |
| --- | --- | --- |
| `modelApiKey` | The Confidential Router API key | With a `trust.model` |
| `oidcClientSecret` | The secret the dashboard presents at the provider's token endpoint | No — a provider whose client is public, with PKCE and no secret, is a shape the pack does not refuse |
| `stateKey` | 32 random bytes, base64. The node derives the key its state volume is sealed with from exactly these | **Yes**, wherever `trust.identityProvider` is present |

The schema refuses each of the mismatches by name: a `stateKey` or an
`oidcClientSecret` in a pack that names no identity provider, and a pack that
names one and carries no `stateKey`. `tools/make-pack.mjs` generates the state
key when your spec names a provider, so there is nothing to invent.

**Put it in the spec once you have one.** Re-running the assembler without a
`stateKey` in the spec generates a *fresh* one, and a node handed a fresh key
cannot open the claim the previous deployment wrote — which is a refused start,
not a silent reset. The assembler says which it did, and never which key it is:

```text
  state key     generated, in credentials (unsigned) — a node with an existing claim will not open it
```

### The rules the officer signs for the local agent

A spec may also carry `guardrails` — a directory of NeMo Guardrails configuration
and the library version — beside its `model`. The assembler hashes every regular
file in that directory and writes the hash into `trust.model.guardrails`, under
the signature; the files themselves travel in a `guardrails` sibling that the
chart renders into the sidecar's own Secret. The node refuses to start when what
is mounted does not hash to what the officer signed. Rails beside no model are
refused outright: there is nothing for them to run around.

## What a node refuses at start-up

There is no degraded mode. A node refuses to start on:

- a pack whose `trust` section is unsigned, signed by another officer, or edited
  after signing;
- a policy set whose files do not match the manifest the officer approved;
- a meaning-hash mismatch between the set and the manifest.

Its first receipt is `policy.loaded`, naming the set it loaded. The platform
attests the code; the code attests its configuration.
