# Identity and authorization

Why a browser can change this organization's boundary at all, who signs what
when it does, and what the result proves to somebody who was not there.

For the procedure, see [Operate your organization](operate-your-organization.md).
This page is the reasoning behind it, written against `main` at `7e5dd0a` and
[ADR-010](adr/ADR-010-operator-console.md).

## The problem the design had to solve

Until the operator console, this application was read-only on purpose, and the
reason was not caution. The boundary is a Cedar policy set a privacy officer
signs, and the node refuses to start on a set whose signature or meaning hash
does not check out. A browser holds no key. So a console that edited the set at
runtime would have turned the officer's signature into decoration, and every
receipt taken under the edited set would have proved nothing about the rule it
was taken under.

The way out is not to give the browser a key. It is to notice that two different
things were being conflated: **who authorized a change** and **what signed the
document**.

## Who signs what

Four signatures, four different jobs. Nothing in this product is signed by a
human from a browser.

| Signed by | What it signs | Where the key is |
| --- | --- | --- |
| **The privacy officer's key**, out of band | The organization pack and the policy set it carries — generation 0, the anchor | Never enters the deployment. Only the public half does, as `pack.officer.jwk` |
| **The organization signing key** | Every generation applied afterwards: the policy set, the applied trust section, the settings, the session parameters, and the chain record linking each to the one before | Generated inside the `node` process, extractable exactly once so it can reach the sealed state, non-extractable thereafter. Published in `identity.json` as `keys.signing` |
| **The receipt key** | Every OpenTelemetry span the node writes | Generated per process, non-extractable, published for that process alone |
| **The identity key** | The handshake proof a peer checks | Generated per process, non-extractable |

The organization signing key is bound to attested hardware exactly as the other
two are: it is served by an attested deployment on the hostname whose TLS leaf is
in its evidence, observed by a peer over a pinned channel, and recorded in that
peer's signed `handshake.peer.identity` span.

## The chain of custody

Four links, each checkable on its own, and the chain is what the claim rests on:

1. The **officer's key**, out of band, signs the pack. The pack names the
   identity provider and carries the original policy set.
2. The **identity provider** authenticates the officer and issues an access token
   carrying their role.
3. The **node** — attested, with its keys bound to that attestation — verifies the
   token and signs the new set.
4. The **receipt** binds the authorization to the document: both meaning hashes,
   the role, a hash of the subject, a hash of the token, the issuer, and the key
   id that verified it.

Three different things are attested by three different means, and conflating them
is the mistake the wording rules exist to prevent:

- the officer's **identity** is attested by the identity provider, not by
  hardware;
- the **signing** is attested by the deployment's own evidence;
- the **content** is the meaning hash both peers compare at the next handshake.

ADR-003 rejected signature by the node's key in place of a human key, and that
rejection still stands — for an *unauthenticated* node key. What changed is that
the node signs only on a request it authenticated to a named human role, and
records who, when, from which issuer, and what moved.

## The node is the only enforcement point

The dashboard container is a confidential OIDC client: Authorization Code with
PKCE `S256`, the code exchanged on the server, the tokens kept in a server-side
session behind an `HttpOnly` cookie. A browser never holds a token.

But the dashboard does not decide anything. It forwards the access token to the
node over loopback, and `apps/node` validates it on every `/internal/console/*`
and `/internal/session/*` request:

- `iss` equals the configured issuer, compared **by equality** and never by
  prefix — which is why a provider whose issuer follows the request's `Host`
  header cannot be used at all;
- `aud` contains the configured client id (or `azp`, where the pack says the
  provider cannot set an audience);
- the signature verifies against the issuer's own JWKS, discovered from
  `/.well-known/openid-configuration` and re-fetched on an unknown `kid`;
- `exp`, `nbf` and `iat` are inside a 60-second skew
  (`CLOCK_SKEW_SECONDS`, one tolerance because they are one question).

The role comes from the claim at the JSON pointer the **signed pack** names. A
role in a request body is ignored. The console's role-aware rendering is a
convenience derived from `GET /internal/console/whoami`, and the node refuses the
write again regardless of what was drawn.

The guard is global and refuses a console route that declares no role, rather
than serving it. That is the decision it is: the next route added to this
namespace is closed until somebody declares a role for it, instead of open until
somebody remembers a decorator.

## Why the identity provider is signed state

Who may authorize a change to a boundary is a trust decision of the same class as
which cloud roots are pinned and which code digests are approved. So it is not a
deployment parameter. It lives in the pack's signed `trust` section as
`trust.identityProvider` — issuer, client id, display name, role claim, the three
role names, and optionally the provider's own deployment evidence.

The client **secret** is a credential, so it travels in the pack's unsigned
`credentials` sibling, where the Router key goes, and for the same reason: the
signed section is copied verbatim into published session bundles.

One parameter of the deployment form would have been one copy of a signed answer,
and two copies can disagree. The form is still two hostnames and one document.

## Keycloak alongside

An organization with no identity provider of its own deploys one beside the node:
the marketplace listing
[`organization-identity`](https://github.com/Super-Protocol/swarm-marketplace-catalog/blob/main/charts/organization-identity/README.md),
Keycloak with a PostgreSQL of its own, in its own cluster space, with deployment
evidence of its own. Its realm is converged by a bootstrap Job, and what it gives
the node is exactly the four pack fields above plus the client secret.

Three of its settings are load-bearing, and each of them fails in a way that
reads as something else:

- it runs with a **fixed issuer hostname**, because the node compares `iss` by
  equality;
- the **access** token carries the three role names and an audience the node can
  match — Keycloak's default `aud` is `account`, which the node refuses;
- the **access** token carries `auth_time`, or no officer can ever apply
  anything.

Because it is its own deployment with its own evidence, it is pinned like a peer:
`trust.identityProvider.evidence` names its host, cloud, cloud build and approved
digest, and the node **verifies that evidence against the running provider before
it reads a key from it** — a pinned channel to the leaf the provider serves, the
evidence fetched on that very channel, the chain checked against the cloud root
the officer pinned, and the observed digest compared with the approved one. It is
the same pass a peer gets, minus the identity document the provider does not
serve. So a replaced provider is refused the way a replaced peer is, and no token
it signs is accepted.

The check runs before the first read and again in front of every later read of
the provider's key set — which is where a rebuilt realm shows up, as a `kid` the
node has never seen. Between reads the observation stands for ten minutes, the
same freshness an officer's own authentication needs. The pinned host has to be
the issuer's own: a pin aimed at another hostname would have the node attesting
one deployment and reading keys from another.

Where evidence is pinned, **a token is accepted only with the digest that
justifies the receipt its change will be written with.** A node built with no way
to run the check, and a momentary gap where a concurrent refusal has dropped the
observation, both refuse rather than accept and publish a receipt with nothing on
it.

A provider that *answers* the evidence path and publishes nothing is refused as a
version nobody approved, not reported as an outage. For a peer a 404 there is the
environment — a cluster space that has just been published serves one for a
moment — but a Keycloak replaced by a deployment that is not on the platform at
all answers 404 forever, and telling the organization to wait would be the wrong
sentence. A 5xx stays an outage.

What it proves is about the **deployment** and not about the socket the keys then
arrive on: discovery and the key set are read with an ordinary request to the same
host, not over the pinned channel. That gap is written down in ADR-010 §6a.1 and
nothing on screen claims otherwise.

Where an organization has not pinned it, nothing is checked and that absence is
printed rather than defaulted — see below.

## What a change receipt records, and what it leaves out

Every applied change is a span signed with the receipt key: `boundary.applied`,
`peers.applied`, `settings.applied`, `key.rotated`, `console.initialised`,
`state.restored`, `set.imported`. The organization-level ones are filed in a
ledger published unauthenticated at
`/.well-known/cohort-agent/ledger/`, because "every change is a receipt" is a
claim a peer has to be able to check.

It carries both meaning hashes, the signing key id, `actor.role`,
`actor.subject_hash` = `sha256(iss + "|" + sub)`, `actor.token_hash`,
`actor.token_jti`, `actor.auth_time`, the issuer, the JWKS key id that verified
the token, the provider's evidence digest where one is pinned — the digest the
node **observed** on the provider's own deployment when it last read its keys, not
the one the signed document declares — and `change.reason_hash`.

It carries **no name, no e-mail and no free text**, because it is published. The
display name the console shows beside a change comes from this deployment's own
sealed store, never from a receipt. The token itself is not in a published
bundle either: it is a bearer credential carrying personal data, so the receipt
holds a hash of it and the organization can produce the token to its own auditor.

## Who may ask, and under which version

Two signed documents answer it, and since SUP-1428 each answers exactly one half.

The **trust section** says which versions may ask: `trust.approvedDigests`, as the
officer signed it in the pack, plus every generation an officer has applied on the
console since. It also carries the officer's word about what each host *is* —
`trust.boundary.role` for this deployment and `trust.peers[].role` for a peer.

The **signed entity store** says what the cohort is made of: one
`Cohort::Organization` per approved trust domain, the datasets and the attribute
classes. It names **no agents**.

The node puts the two together at load time. For each approved `(hostname, digest)`
it synthesizes one `Cohort::Agent` — the id embeds the first twelve hex of the
digest, the Cedar parent is the organization of that trust domain, the role is the
one the officer gave it — and the set a Cedar decision is taken against is the
signed store plus those agents.

That is what makes *approve a version* a real operator action. An approval reaches
the verifier and the engine in the same breath, so the peer that passes the digest
check is a principal the engine knows; it survives a restart because it is on the
applied chain; and it needs no officer signature, because the officer already signed
what a role and an organization are. A revoke is the same fact backwards: the agent
goes with the last approved digest of that host, and the peer's next handshake is
BLOCKED at the digest stage rather than ERRORed at a pre-check.

It is also why a listing re-pin is no longer a two-document edit. Before it, the
trust section took the new digest and the entity store kept the old one, and every
exchange of the recording stand was refused as a principal nobody had described —
after all four attestation checks had passed (SUP-1417). A re-pin now needs a new
pack and nothing re-signed by a human.

What an officer still cannot do from the console is name a new organization. Adding
a peer whose trust domain the signed store describes nowhere is refused with the
field that is wrong, because the derived agent would have no organization to belong
to — and which organization a host is part of is a fact about the cohort that only
the officer can state, out of band, in a re-signed entity store.

## What `verify` proves about an authorization

For every policy set in a bundle, `verify` resolves which key signed it. If the
officer key of the anchor pack signed it, it is the origin set. Otherwise the set
must verify with a signing key the node's identity document lists, current or
retired, **and** `provenance.json` must carry an unbroken chain of records back
to a set the officer signed — each record signed by the organization
signing key, each naming its predecessor's policy hash, each naming an actor.
Then the report reads:

```text
boundary <hash>: applied through the console by an officer, authorized by <issuer>
(identity attested by the identity provider, not by hardware); signed inside
deployment <digest>
```

The applied **trust** section is its own chain, checked the same way, and prints
its own line.

Because the `Cohort::Agent` entities are derived rather than signed, the snapshot in
the bundle is the only place they are written down — and a snapshot is a file the
node wrote about its own decision. So `verify` rebuilds the evaluated set from the
two documents somebody signed, the archived policy set's entity store and the
published trust section, and compares it with the snapshot. A snapshot naming an
agent no published section accounts for is FAILED; so is a derived agent that is not
the one those documents mean, and so is a snapshot an entity the signed store names
was taken out of. The approvals it rebuilds from are every generation the bundle
publishes rather than the one in force at the end, because a decision taken before
an officer revoked a version was taken against the agent that version had — and an
agent the archived store names verbatim is allowed whatever the trust says, which is
what keeps a recording made before SUP-1428 verifying.

Three verdicts fall out of that, and the difference between them matters:

- a set signed by a signing key with **no chain** is `NOT VERIFIED` — a set the
  node signed and never applied;
- a chain whose **origin the anchor's pack does not sign** is `NOT VERIFIED`;
- a chain that is present but whose identity provider is **not pinned** prints
  `identity provider: not attested` among the things the run could not prove;
- a chain that names a provider digest is compared with the pin the trust section
  in force carries, and passes **only if the two are the same number**. A record
  that names another version is "not proven" with both numbers in the line, not
  `NOT VERIFIED`: every record written before 0.2.2 carries the digest the
  settings *declared* rather than one the node observed, and an officer may have
  moved the pin since.

The parenthesis in that line is the whole honest reading. The deployment that
signed is attested by hardware. The person who authorized is attested by an
identity provider, which is software somebody else runs.

## What this does not close

From [ADR-008](adr/ADR-008-threat-model.md) and ADR-010 §6, stated rather than
implied:

- **A compromised identity provider that attests correctly** can authorize
  changes until somebody notices. What makes it noticeable is that every change
  is a published receipt and a moved meaning hash peers see at the next
  handshake. The way back is the out-of-band officer key: a re-signed pack
  re-anchors the node, and that pack can name a different provider.
- **A stolen access token** is worth whatever the realm's access-token lifespan
  is — five minutes on `organization-identity` 0.1.2 — and an officer write needs
  an authentication inside ten minutes on top of that. Tokens never reach browser
  JavaScript, so a theft has to come from the dashboard server's memory, which is
  inside the Pod.
- **An identity-provider administrator can grant the officer role.** That is the
  organization's own identity governance, outside this application. The console
  records who used a role; it does not decide who has one.
- **The provider's keys arrive on their own connection.** The node verifies the
  provider's deployment on a pinned channel and then reads discovery and the key
  set with an ordinary request to the same host. So what is proven is that the
  deployment at the issuer's host was the approved version when its keys were last
  read, not that those key bytes came off the attested channel. Routing the key
  fetch through the pinned channel is open (ADR-010 §6a.1).
- **A provider nobody pinned is not checked at all.** `trust.identityProvider.evidence`
  is optional, and a deployment that omits it gets no check and no
  `idp.evidence_digest` on its receipts. The Settings screen says so and `verify`
  prints it.
- **A second factor is not yet provable from a receipt.** The provider asks an
  officer for a one-time code, and on `organization-identity` 0.1.2 the token's
  `acr` reads `"1"` either way and carries no `amr`. So the node records what it
  verified and the console must not present `acr` as evidence of a second factor.
- **Truncation of the state volume.** A host operator can remove the newest
  generation, or restore an older copy of the volume, and the node finds a chain
  that opens and verifies all the way through — and starts on the earlier,
  **wider** boundary. Nothing on the volume can record where the head is in a way
  the node can check. Detection is external: the published ledger, the
  `policy.hash` each peer recorded at its last handshake, and the officer's
  export.
- **A deployer holding both the state Secret and the volume** can unwrap the
  signing key offline and sign a set nobody applied. Such a set has no chain and
  `verify` fails it, and it still has to be mounted into an attested deployment
  to be served. Closing this properly needs platform sealing.
- **Four-eyes approval** — two officers per apply — is designed and not built. The
  settings screen serves the row saying one officer, rather than leaving the
  question off the screen.

## Sentences nobody here may write

Each is a claim the architecture does not support, and
`apps/dashboard/src/copy/wording.spec.ts` fails the build if one appears in the
console's copy. They are equally forbidden in these pages.

| Never | Because |
| --- | --- |
| `the officer signed the boundary`, `the officer's signature` | The node signed it, inside the perimeter, on the officer's authorized request |
| `hardware-verified officer`, `attested officer` | The identity provider attests the person; hardware attests the deployment |
| `the console is attested` | The deployment is attested. The console is a screen on it |
| `changes take effect on peers immediately` | At their next handshake, and no earlier |

## What to read next

- **[Operate your organization](operate-your-organization.md)** — the flows this
  page explains.
- **[Write your own policy bundle](write-a-policy-bundle.md)** — the officer-signed
  anchor every chain above starts at.
- **[ADR-010](adr/ADR-010-operator-console.md)** — the decision in full, with the
  alternatives and the open questions.
