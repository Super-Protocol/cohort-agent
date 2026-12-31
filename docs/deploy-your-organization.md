# Deploy your own organization

Bring up one Cohort Agent node for your organization, in your own Swarm cloud,
so that other organizations' nodes can attest it and admit it.

You already have a Swarm cloud and know how to deploy a marketplace application
into it. What this page covers is the part specific to Cohort Agent: what a
deployment supplies, the order the steps have to happen in, and what moves the
evidence digest other organizations approve.

This page describes marketplace listing version `0.1.6` as it stands in
[`listing/`](../listing/README.md) on `main` at `6925e5b3`. That listing reaches
the public marketplace catalog through a mirror pull request into
`Super-Protocol/swarm-marketplace-catalog`, which has not landed yet; until it
does, the definition in this repository is the authoritative copy.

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

Since listing `0.2.0` the board hostname can be put behind your own identity
provider, and **that is not a parameter either**. Who may authorize a change to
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
therefore also has the Router key on disk, as the other three containers do. All
four are the same Pod and the same perimeter — ADR-008 already treats a
compromise of any of them as "approved code or not" — but a reader counting which
containers can see `credentials` should count four, not three.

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

Exit code 0. It runs `helm lint`, the golden renders and the chart invariants.
Use `UPDATE=1 listing/tests/run.sh` after an intended chart change.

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
session is one session id.

## What the node refuses at start-up

There is no degraded mode. The node refuses to start on a pack whose trust
section is unsigned, signed by another officer or edited after signing, and on a
policy set whose files do not match the manifest the officer approved.

## What the node hostname serves, and to whom

Everything the gate serves on the node hostname is unauthenticated on purpose —
it is what a caller must be able to read *before* it trusts anything here:

- `/.well-known/cohort-agent/identity.json` and `/.well-known/agent-card.json`;
- `/a2a/handshake/hello` and `/a2a/handshake/prove`;
- `/a2a`, which is refused without the session those hand out;
- `/public/status`, the board's input;
- `/.well-known/cohort-agent/receipts/<session-id>/`, this node's part of the
  receipt bundle.

`/.well-known/swarm-evidence` is the platform's and is answered in front of all
of it.

**If you put an auth proxy here, exclude the `/.well-known/` paths and the
handshake.** On a host where the identity path answers with a redirect or a 403,
a handshake fails in a way that reads as an attestation failure.

The board is on its own hostname and serves the console and the streams behind
it. It is a second host rather than a path so that nothing about a screen sits in
front of the handshake.

**Everything on the board hostname is behind the login**, `viewer` included, on a
deployment whose pack names an identity provider (ADR-010 §1.5) — the Session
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

The four images the listing pins are public on GHCR and pull anonymously, so a
deployment needs no pull secret. The chart's `imagePullSecret` values remain for
a private mirror.
