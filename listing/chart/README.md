# `cohort-agent` chart

One Cohort Agent node: one Pod with `gate`, `node` and `records-mcp`, one
Service, one Ingress on the chosen hostname, a ConfigMap that carries the
hostname and two Secrets that carry everything organization-specific.

A first cut, landed in SUP-1269 so that the first real node pair could be
deployed on the development cloud before the recording clouds existed. SUP-1251
finishes the listing (`../app.yaml`), the SBOM and the Lab C version on top of
it.

## What a deployment has to supply

| Value | |
|---|---|
| `hostname` | The host this node answers on. Its Deployment Evidence is published there, every handshake proof is bound to it, and it is the node's SPIFFE trust domain. Nothing here guesses it. |
| `organizationPack` | The signed organization pack, as a JSON string. Sensitive. |
| `images.*.digest` | One digest per image. The listing declares them and the marketplace rewrites the spec to them. |
| `imagePullSecret.dockerconfigjson` or `.name` | Only until the GHCR packages go public with the repository (SUP-1260, ADR-007 item 4). |

## The pack is the whole of the organization

Everything that makes this deployment *this organization* is in one signed
document and therefore in one Secret (ADR-007 item 6): the role, the pinned cloud
roots with their cached collateral, the approved peer digests, this node's own
evidence digest, the dataset pointer, the officer's public key — and, under
`policies`, the files of the policy set the same officer signed:

```json
{
  "version": "1",
  "organization": "clinic",
  "officer": { "kid": "…", "jwk": { … } },
  "trust": { "organization": "clinic", "roots": [ … ], "peers": [ … ],
             "approvedDigests": [ … ], "boundary": { … } },
  "trustSignature": "…",
  "policies": {
    "boundary.cedar": "…", "entities.json": "…",
    "policy-set.json": "…", "policy-set.sig": "…", "schema.cedarschema": "…"
  }
}
```

The chart writes `pack.json` from those bytes **unaltered** — base64 of the
string it was given, never a re-serialisation — because a pack is the document a
sceptic diffs against what the officer signed. `policies` is read out of it to
fill the second Secret, which the node reads as a directory.

The node refuses to start on a pack whose trust section is unsigned, signed by
another officer or edited after signing, and on a policy set whose files do not
match the manifest the officer approved. There is no degraded mode.

## Why two deployments render the same manifests

ADR-007 item 6: a listing version has one evidence digest per collecting-cloud
API build, so two deployments may differ only in fields that are declared as
excluded. This chart keeps to that in three ways, and `../tests/run.sh` asserts
each of them:

- the hostname reaches the containers through a ConfigMap whose `/data` is
  excluded, so the Pod spec carries no hostname at all;
- the Ingress carries `swarm.io/exclude-evidence-fields` for its `host` (and for
  its TLS host list where TLS is enabled here);
- both Secrets are mounted **whole**, with no `items` list, so the Pod spec names
  the Secrets and never their keys — a per-organization key list in the spec
  would be a per-organization digest.

The test that matters most renders the chart for two organizations, masks the
hostname, drops the Secrets and diffs: the result has to be empty.

## The public surface, and the surface that must stay private

The Ingress routes `/` to `gate`, and everything `gate` serves is
unauthenticated on purpose (architecture 2.4):

- `/.well-known/cohort-agent/identity.json` and `/.well-known/agent-card.json` —
  what a caller must be able to read *before* it trusts anything here;
- `/a2a/handshake/hello` and `/a2a/handshake/prove` — what establishes who a
  caller is;
- `/a2a` — refused without the session those hand out.

`/.well-known/swarm-evidence` is the platform's and is answered in front of this.
If a deployment ever puts an auth proxy here, the `/.well-known/` paths and the
handshake have to be excluded from it: on a stand where the identity path answers
with a redirect or a 403, a handshake fails in a way that reads as an attestation
failure.

`node` and `records-mcp` bind `127.0.0.1` and have no container port and no
Service. That is what makes "the gate is the only way in" a boundary rather than
a convention — `/internal/identity`, `/internal/exchange`, `/internal/a2a` and
`/internal/handshake/initiate` are reachable from inside the Pod and from nowhere
on the network.

## Rendering it locally

```bash
listing/tests/run.sh          # helm lint, golden renders and the invariants
UPDATE=1 listing/tests/run.sh # after an intended change
```
