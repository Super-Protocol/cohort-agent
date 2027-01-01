# Deploy your own organization

Bring up one Cohort Agent node for your organization, in your own Swarm cloud,
so that other organizations' nodes can attest it and admit it.

You already have a Swarm cloud and know how to deploy a marketplace application
into it. What this page covers is the part specific to Cohort Agent: what a
deployment supplies, the order the steps have to happen in, and what moves the
evidence digest other organizations approve.

This page describes the chart and the listing as they stand in
[`listing/`](../listing/README.md) on `main` at `7e5dd0a`. The newest version
measured and declared there is `0.1.6`'s successor `0.1.8`; the operator console
— the dashboard container, the state claim and the rails sidecar — is what the
next version declares, and the sections below marked **since `0.2.0`** describe
what the chart renders for it rather than a version already on the stand.

A listing reaches the public marketplace catalog through a mirror pull request
into `Super-Protocol/swarm-marketplace-catalog`. Until a version lands there, the
definition in this repository is the authoritative copy.

## The form is two hostnames and one document

Everything that makes a deployment *your* organization — the role, the clouds
you trust, the digests you approve, your policy set, your dataset, your study
brief, your model endpoint and its key — is inside the signed organization pack.
So none of it is a question on the form.

| Section | Field | |
| --- | --- | --- |
| Access | Node hostname | Where this node answers. Its Deployment Evidence is published here, every handshake proof a peer checks is bound to it, and it is the node's SPIFFE trust domain. **Immutable.** |
| Access | Board hostname | Where the read-only board is served — its own host, never a path under the node's. **Immutable.** |
| Organization | Organization pack | The signed pack, as JSON. Sensitive. Blank on a reconfigure means keep the one that is there. |
| Board | Peer status pages | Optional. Comma-separated `https://<peer>/public/status` addresses the board draws cards for. |
| Board | Card order | Optional. Comma-separated hostnames, in the order the cards should appear. |

Both hostnames are immutable because other organizations' packs name yours. A
rename puts your node outside the trust domain each of them pinned, and every
one of those packs has to be re-signed before you are reachable again.

### Signing in to the console

Since `0.2.0` the board hostname can be put behind your own identity provider,
and **that is not a parameter either**. Who may authorize a change to
your boundary is a trust decision of the same class as which cloud roots you pin,
so it lives in the signed pack as `trust.identityProvider`
([ADR-010](adr/ADR-010-operator-console.md) §1.3):

```json
"identityProvider": {
  "issuer": "https://your-idp.example/realms/your-org",
  "clientId": "cohort-agent",
  "displayName": "Your organization's identity",
  "roleClaim": "/roles",
  "roles": { "officer": "officer", "operator": "operator", "viewer": "viewer" }
}
```

`roleClaim` is a JSON pointer because providers disagree about where the roles
are: Keycloak's realm roles are at `/realm_access/roles`, and a realm with a
role mapper of its own puts them at `/roles` as well. `audienceClaim` may be set
to `"azp"` for a provider that cannot put an audience on an access token at all.
`evidence` pins the provider's own Deployment Evidence, where it runs on a cloud
that publishes some.

The client **secret** is a credential, so it goes beside the signed section and
not inside it, exactly where your Router key goes:

```json
"credentials": { "oidcClientSecret": "…" }
```

A pack with no `identityProvider` is a deployment with no door, which is what
every `0.1.8` deployment is: the console reads the boundary and records
proposals, and a change is a new policy set you sign out of band.

One consequence worth knowing before you read the Pod's mounts: since `0.2.0`
the **pack Secret is mounted into the dashboard container too**, because that
container is the OIDC client and the client secret travels in the pack. It
therefore also has the Router key on disk, as the other containers do. The chart
mounts the pack into **every** container it renders, and `listing/tests/run.sh`
asserts it. They are one Pod and one perimeter — ADR-008 already treats a
compromise of any of them as "approved code or not" — but a reader counting which
containers can see `credentials` should count all of them, not three.

Three things about the provider are worth checking before you sign the pack,
because each of them breaks in a way that reads as something else:

- It must run with a **fixed issuer hostname**. A provider that derives `iss`
  from the request's `Host` header cannot be pinned, and the node compares `iss`
  by equality.
- The **access** token has to carry the three role names and an audience the node
  can match. On Keycloak that is a realm-role mapper and an audience mapper; the
  default `aud` is `account`, which the node refuses.
- The **access** token has to carry `auth_time`, or no officer will ever be able
  to apply anything: a write needs an authentication inside ten minutes, and a
  silently refreshed token does not move it. On Keycloak that is the `basic`
  client scope as a default on the client.

### If your organization has no identity provider

Deploy one beside the node:
[`organization-identity`](https://github.com/Super-Protocol/swarm-marketplace-catalog/blob/main/charts/organization-identity/README.md)
in the marketplace catalog — Keycloak with a PostgreSQL of its own, in its own
cluster space, with deployment evidence of its own. Its form asks for the issuer
hostname, the realm, the client id, the origins your console is served on, and
optionally a first officer; its bootstrap Job converges the realm.

Four of its outputs go into your pack, and nothing else does: the issuer, the
client id, the client secret, and — where you pin it — its evidence digest with
the cloud and cloud build it was measured on. Read the chart's README for the
realm contract and for its backup and restore procedure; neither is repeated
here, because a second copy is how two documents start disagreeing.

Because it is its own deployment with its own evidence, its realm database is
state outside your node's sealed claim and carries the same VM-boot caveat as
every other volume on these clouds.

### The state key

A pack that names an identity provider must also carry
`credentials.stateKey` — 32 random bytes, base64, beside the client secret and
the Router key in the unsigned `credentials` sibling. `tools/make-pack.mjs`
generates one when your spec names a provider and refuses one when it does not.

The node derives its envelope key from exactly those bytes and writes everything
on the state volume as AES-256-GCM envelopes under it, with each file's own path
as additional authenticated data. A volume sits outside the TEE and a host
operator can read and rewrite it, which is what the sealing answers: without the
key the envelopes mean nothing, and a rewritten one does not open. **A node that
finds a claim it cannot open with its `stateKey` refuses to start** — the same
no-degraded-mode rule as a bad pack signature. Keep the key with the pack:
a deployment given a different one cannot open the state the previous one wrote.

A parameter asking for the role, or for the trust roots, would be a second copy
of something your privacy officer already signed, and two copies can disagree.
Worse, a role rendered into the manifests would make every role attest to a
different digest, so "the version this organization approved" would quietly mean
"the version in this organization's role"
([ADR-007](adr/ADR-007-repository-ci-images-listing.md) item 6).

## The order, and why it is an order

A pack needs an evidence digest, and an evidence digest can only be read from a
deployment. So the first deployment is a measurement, not the final one.

### 1. Pin the cloud roots

One `policy pin-root` per cloud whose nodes you will talk to — your own
included. A pinned root is a certificate a human verified a TEE quote for
against a live control plane; nothing assembles one for you. See
[Write your own policy bundle](write-a-policy-bundle.md) step 5.

### 2. Deploy once, and read the digest from the cloud

Deploy with a provisional pack, let the cloud publish, then read
`GET …/deployments/<id>/evidence` and take `evidenceDigest` from what the cloud
published.

**Read it from the cloud, not from a render.** A deployment's
`expectedEvidenceDigest` field is the marketplace's own pre-apply render value,
which is a different number. Only the published evidence's `matchesExpected`
compares against what the listing declares.

### 3. Assemble and sign the real pack

Put your own digest into `boundary.evidenceDigest`, and the digests you approve
for your peers into `approvedDigests` — one entry per hostname and collecting
cloud API build. Peers whose digest you have not approved are refused at the
gate, which is the control working, not a misconfiguration.

**The policy set is not touched by a digest.** The node derives the Cedar
principal of each approved version from the trust section at load time, so a
re-pin is a new pack and nothing re-signed by a human (ADR-003, amendment). What
`entities.json` does have to name is one `Cohort::Organization` per host you
approve a version for, with its `trustDomain`; `make-pack.mjs` refuses a pack
whose store is missing one and the node refuses to start on it. Give each peer a
`role` in `peers[]` beside its `displayName` — `laboratory`, `sponsor`,
`clinic` — which is the word your screens name it by.

### 4. Reconfigure with the signed pack, and publish

`unpublish` → `reconfigure` → `publish`. **Never `unpublish` → `publish`.**
An `unpublish` deletes the workloads and `publish` does not re-apply them: the
space comes back published, the deployment reads `running`, and there are no
pods at all. Measured on the recording stand, on a node that sat empty for ten minutes
while its peers waited for it
([`listing/README.md`](../listing/README.md)).

Nothing in the pack moves the evidence digest. All five of the recording's
deployments had their whole organization pack and policy set re-signed and
swapped in afterwards — a full re-render — and every digest was unchanged, with
the role, dataset, peers, approved digests and officer all different between
them.

## What does move the digest

A listing version has one evidence digest per collecting-cloud API build, and
two deployments of one version may differ only in fields the listing declares as
excluded. Three properties of the chart keep that true, and
`listing/tests/run.sh` asserts each:

- the hostname reaches the containers through a ConfigMap whose `/data` is
  excluded, so the Pod spec carries no hostname at all;
- the Ingress carries `swarm.io/exclude-evidence-fields` for its `host`, and for
  its TLS host list where TLS is enabled;
- both Secrets are mounted **whole**, with no `items` list, so the Pod spec names
  the Secrets and never their keys — a per-organization key list in the spec
  would be a per-organization digest.

What *does* change the digest is anything in the Pod spec: the board container,
the session id, the poll interval, an image reference. Those are properties of a
listing version, not of a deployment, which is why the form does not ask about
them.

You can check the invariants yourself, with no cloud:

```console
$ listing/tests/run.sh
...
  ok    the board's peers are not a value in the Pod spec
  ok    the board's peers come from the excluded ConfigMap
  ok    no route to the node's internal surface, dashboard or not
  ok    the console's own origin comes from the excluded ConfigMap
  ok    the origin is the board hostname over https
  ok    the pack is mounted into all four containers, the dashboard included
  ok    the render names no `issuer` of its own
  ok    the render names no `clientId` of its own
  ok    the render names no `roleClaim` of its own
  ok    the render names no `identityProvider` of its own
  ok    the render names no `oidcClientSecret` of its own
  ok    the state claim is rendered
  ok    the claim is named from the release
  ok    the Pod mounts the claim
  ok    the receipt store moved onto the claim
  ok    the node is told where its applied state is
  ok    the receipts are no longer an emptyDir of their own
  ok    the state claim is the same object in both golden renders
  ok    a pull secret is rendered when one is given
  ok    no pull secret is rendered when one already exists
  ok    an existing pull secret is referenced by name

a pack without a policy set is refused
  ok    refused, naming what is missing

a dashboard without a hostname of its own is refused
  ok    refused, naming what is missing

a render without a hostname is refused
  ok    refused, naming what is missing

all checks passed
```

The five `names no ... of its own` lines are the identity provider staying out of
the Pod spec, which is what keeps one evidence digest per listing version when
every organization signs in through a different realm.

Exit code 0. It runs `helm lint`, the golden renders and the chart invariants.
Use `UPDATE=1 listing/tests/run.sh` after an intended chart change.

## The state volume, and what it survives

Since `0.2.0` the Pod mounts a `PersistentVolumeClaim` named after the release at
`/var/lib/cohort/state`, `ReadWriteOnce`, 1 Gi. Every generation an officer
applies is written there, sealed, and the receipt store moved onto it from an
`emptyDir` — a change receipt that did not survive the restart after it would be
a receipt of nothing.

The claim, its name and its mount are in the Pod spec, so they move the digest
once per listing version. What is written inside it does not. Its **size cannot
be changed after creation** — a claim whose `requests.storage` moves fails the
apply — so 1 Gi is permanent for the version, and the listing's
`resources.min.storage` is `2Gi` so that the claim binds inside the space the
cloud creates.

| Event | The applied state |
| --- | --- |
| Pod restart, reschedule inside the confidential VM | Survives |
| `unpublish` → `reconfigure` → `publish` | Survives |
| A move to a new listing version | **Lost.** A new deployment is a new namespace and a new, empty claim |
| A boot of the confidential VM | **Lost.** The platform wipes and re-encrypts the state disk on every boot |

On both recording clouds a claim is backed by `rancher/local-path-provisioner`
on that state disk, and no durable storage class exists anywhere in the platform
([ADR-010](adr/ADR-010-operator-console.md) Q18). So the two losses are the
platform's shape, not a configuration you can correct.

What carries the applied history across them is the officer's export of the
state archive and the published ledger, which peers have already observed.
**Take an export before a planned version move.**

### The first start, and the start after a loss

On a start with an empty claim the node bootstraps: the officer-signed policy set
and the pack's `trust` section become generation 0, the organization signing key
is generated, and `console.initialised` is emitted with `state.found: false`. On
every later start it loads the newest generation, verifies its signature, and
verifies that the chain back to generation 0 is unbroken and that generation 0 is
still the set and trust section the officer signed in the pack it was mounted
with.

A pack re-signed with a **different** officer key, or with a different origin
set, is a deliberate reset by the organization and **wins**: the node archives
the old chain, starts a new generation 0 from the pack, and emits
`state.restored`. That is the out-of-band officer's way back in, and the only
path that discards applied state.

## One session id across every participant

`sessionId` is what every node files its receipts under, and the only key
`verify --from <hostnames>` has to merge their parts by. It resolves the session
from the first host it is given and then asks the rest for a manifest under that
id. Unset, a node falls back to `s-<organization>`: five organizations publish
five sessions, four hosts answer 404, and the assembled bundle is one node — which
can never carry anybody else's evidence or policy set, because each of those
travels in its own node's part.

It therefore has to be the same answer in every deployment that takes part, and
it is in the Pod spec, so only a listing version can say it. One recorded
session is one session id. It is the same answer for a deployment that is
*refused*, too, which is the second reason it cannot be derived from anything a
peer is told: a node refused at the digest step is never handshaken, so it never
learns an id from anybody — and the bundle that shows it refused is missing the
refused node otherwise.

## Redeploying a cohort: the sponsor last

The session id outlives a Pod and the sponsor's arc does not. A node that holds
a study brief opens its session when its Pod starts, handshakes each peer once,
and archives what it saw each of them serving: the evidence bundle, the TLS leaf
it was pinned to, and the identity document served on it. Nothing re-handshakes
afterwards, because a peer's archived document is evidence about a moment and a
later observation cannot replace it.

So **bring the sponsor up last**, and where a migration has already moved a peer
under a running sponsor, **restart the sponsor** once every peer is on the
version it declares. Otherwise the sponsor keeps publishing, under the session
every participant files into, the deployment it handshook — while the peer now
serving publishes its own document beside it. Both parts are true and `verify`
says so: the sponsor's observation names a deployment digest the peer's own
document no longer names, and the key binding of that peer is reported as
attested by an observation of a deployment that is gone. The bundle is not
refused and nothing contradicts itself — an observation is filed under the digest
of what was observed, so two deployments of one peer are two files — but the
session is not VERIFIED until the sponsor has seen what is serving now.

## What the node refuses at start-up

There is no degraded mode. The node refuses to start on a pack whose trust
section is unsigned, signed by another officer or edited after signing, and on a
policy set whose files do not match the manifest the officer approved.

Since `0.2.0` it also refuses a state claim it cannot open with the pack's
`credentials.stateKey`, and a claim whose chain of generations does not verify
back to the set and trust section the mounted pack's officer signed. A tamper is
a refused start, not a quiet fall back to the pack.

## What the node hostname serves, and to whom

Everything the gate serves on the node hostname is unauthenticated on purpose —
it is what a caller must be able to read *before* it trusts anything here:

- `/.well-known/cohort-agent/identity.json` and `/.well-known/agent-card.json`;
- `/a2a/handshake/hello` and `/a2a/handshake/prove`;
- `/a2a`, which is refused without the session those hand out;
- `/public/status`, the board's input;
- `/.well-known/cohort-agent/receipts/<session-id>/`, this node's part of the
  receipt bundle;
- `/.well-known/cohort-agent/ledger/`, the organization ledger — every change
  this organization applied, with its signature. It is public for the same
  reason the receipts are: "every change to this boundary is a receipt" is a
  claim a peer has to be able to check. It carries hashes, opaque subject
  hashes, roles and timestamps, and nothing a person is identified by.

`/.well-known/swarm-evidence` is the platform's and is answered in front of all
of it.

**If you put an auth proxy here, exclude the `/.well-known/` paths and the
handshake.** On a host where the identity path answers with a redirect or a 403,
a handshake fails in a way that reads as an attestation failure.

The board is on its own hostname and serves the console and the streams behind
it. It is a second host rather than a path so that nothing about a screen sits in
front of the handshake.

**Everything on the board hostname is behind the login**, `viewer` included, on
a deployment whose pack names an identity provider (ADR-010 §1.5) — the Session
Room, Receipts, the verify reader, the console and the streams. In front of it:
`/auth/*`, the sign-in page, and `/api/healthz`, which has to answer while nobody
is signed in or the Pod never becomes ready. On a deployment whose pack names no
provider the board is unauthenticated as before, and you **serve it to the right
people** yourself — it shows your organization's own session.

The dashboard's sessions are in memory, which is what `replicas: 1` makes
correct. A restart signs everybody out; so does a republish, which is a new node
session anyway.

`node` and `records-mcp` bind `127.0.0.1`, have no container port and no
Service. That is what makes "the gate is the only way in" a boundary rather than
a convention: `/internal/identity`, `/internal/exchange`, `/internal/a2a` and
`/internal/handshake/initiate` are reachable from inside the Pod and from
nowhere on the network.

## Image pull

The images the listing pins are public on GHCR and pull anonymously, so a
deployment needs no pull secret. The chart's `imagePullSecret` values remain for
a private mirror.
