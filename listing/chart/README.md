# `cohort-agent` chart

One Cohort Agent node: one Pod with `gate`, `node` and `records-mcp` — and
`dashboard` when a deployment asks for it — one Service, one Ingress on the
chosen hostname, a ConfigMap that carries the hostname and two Secrets that carry
everything organization-specific.

Since 0.2.0, beside it in every deployment, the organization's **identity
provider** (ADR-010 item 1): Keycloak and its PostgreSQL, realm `cohort`, a
bootstrap Job, and a third hostname. See [The identity component](#the-identity-component).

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
| `imagePullSecret.dockerconfigjson` or `.name` | Optional. The GHCR packages are public and pull anonymously, so a deployment needs no pull secret; these values remain for a private mirror (SUP-1260, ADR-007 item 4). |
| `dashboard.*` | The demo dashboard, off by default. See below. |
| `identityHostname` | The host Keycloak answers on. The issuer every token names is on it. Required. |
| `identity.secretSeed` | At least 16 characters; every identity credential is derived from it. The listing generates it. Sensitive. |
| `identity.firstOfficer.{username,email,password}` | The first officer, created by the bootstrap Job with a one-time password. Sensitive. |
| `images.keycloak`, `images.postgresql` | The bitnami Keycloak 26 and PostgreSQL 17 images, by digest in the listing. |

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
  "trust": { "organization": "clinic", "roots": [ … ],
             "peers": [ { "hostname": "…", "organization": "…", "displayName": "Lab A",
                          "cloud": "…", "cloudBuild": "…" } ],
             "approvedDigests": [ … ],
             "boundary": { "displayName": "Clinic", … } },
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

## What the first two deployments measured

Two deployments of this chart on `cohort-dev` on 2026-12-27 (SUP-1269), as `clinic` and `lab-a`
with different hostnames, different organization packs, different officer keys and different
policy sets, published **the same** Deployment Evidence digest,
`bba21bbf8ac7c22197082e1a343cafca09eaa3e68992ce5aa310c1014fed02cc`. Replacing both packs and
re-rendering left the marketplace's own `renderDigest` unchanged, which is the Secret placement
witnessed rather than argued.

Two other things that deployment taught, both now asserted by `../tests/run.sh`:

- **Request must equal limit.** A cluster space is created with a LimitRange whose
  `maxLimitRequestRatio` is 1 and whose floor is 100m / 128Mi. A container that asks for less than
  its limit is refused *at admission*: no Pod is created, the ReplicaSet reports `FailedCreate`,
  and what an operator sees is a hostname answering 503. The first render of this chart broke that
  rule.
- **A container that exits is a Pod that restarts forever.** `records-mcp` is inert, not absent;
  it serves `/healthz` on localhost and stays up.

A third is not the chart's to fix: nothing outside the Pod can reach `/internal/*` on a published
cluster space, which is what makes the gate's monopoly real and also means a handshake has to be
started by the node itself (architecture 2.3 and 2.7).

## The demo dashboard

`dashboard.enabled` adds a fourth container and a second Ingress host: a
read-only screen of this node's own session, for this organization (SUP-1249,
ADR-009).

**Enabling it changes the evidence digest.** It is a container in the Pod, so the
Deployment spec differs, and a deployment that serves a board is a different
measured version from one that does not. That is why it is off by default and why
the chart tests render it as its own case — the listing has to declare which
version a deployment runs, and "with the dashboard" is one.

| Value | |
|---|---|
| `dashboard.enabled` | Off by default. |
| `dashboard.hostname` | The host the board is served on. Its **own**, never a path under the gate's: everything on the gate's hostname is protocol surface a peer reads before it trusts anything. Required when enabled. **Serve it to the right people.** |
| `dashboard.peerStatusUrls` | The other organizations' public status pages (`https://<peer>/public/status`). The only addresses the dashboard reaches over the network; its own node and gate it reads over loopback. |
| `dashboard.boardOrder` | Hostnames in the order the organizations appear on screen. |

The last two are per-organization, so they go through the public ConfigMap whose
`/data` is excluded from the evidence, exactly as the hostname does. A list of
peers rendered into the Pod spec would make two deployments of one listing version
measure differently (ADR-007 item 6); the chart tests check that it does not.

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

With the dashboard enabled, its own hostname routes to its own port and serves
one read-only page and the stream behind it. It is on a second host rather than a
path so that nothing about a screen sits in front of the handshake.

`node` and `records-mcp` bind `127.0.0.1` and have no container port and no
Service. That is what makes "the gate is the only way in" a boundary rather than
a convention — `/internal/identity`, `/internal/exchange`, `/internal/a2a` and
`/internal/handshake/initiate` are reachable from inside the Pod and from nowhere
on the network.

## The identity component

Designed against the SUP-1375 draft of ADR-010 (#83, closed). The record merged
as `docs/adr/ADR-010-operator-console.md` (`ab13be3`) runs Keycloak as a separate
deployment and configures the provider in the signed pack instead; the
"ADR-010 item N" citations in this chart are the draft's numbering. Which design
holds is open on SUP-1390.

Every deployment ships its own identity provider, **fixed on** for the reason
the board is: a component some deployments of a version run and others do not
gives the version two evidence digests (ADR-007 item 6). An organization with an
identity provider of its own brokers it through this Keycloak, which stays the
one issuer the node trusts.

| Object | |
|---|---|
| Deployment `…-identity` | Keycloak 26.1.2 (bitnami), `kc.sh start` in production mode, plain HTTP behind the cloud gateway, one replica, read-only root filesystem. 500m / 2Gi, heap capped at `-Xmx768m`. |
| Deployment `…-identity-db` | PostgreSQL 17 (bitnami) on PVC `…-identity-db` (1Gi, default StorageClass). 250m / 512Mi. |
| Services `…-identity` (8080), `…-identity-db` (5432) | Inside the namespace only. |
| Ingress `…-identity` | `identityHostname` → Keycloak. Its own object, so its excluded pointer is `/spec/rules/0/host` whatever the board switch does. |
| ConfigMap `…-identity-bootstrap` | `realm.json` and `bootstrap.sh` — identical in every deployment, attested in full. |
| Job `…-identity-bootstrap-<hash of that ConfigMap>` | Applies the realm over Keycloak's admin API. Idempotent. |
| ConfigMap `…-identity-java-heap` | `JAVA_OPTS_KC_HEAP`. |
| Secrets `…-identity-env`, `…-identity-db`, `…-identity-bootstrap`, `…-oidc` | Every per-deployment value: the hostname for `KC_HOSTNAME`, the derived passwords, the client secret, the first officer, the dashboard's session key. Each consumed whole by one consumer. |

### What was carried over, and from where

The catalog's `conversational-analyst-identity` chart (0.8.0) has run Keycloak
beside a tenant application on Swarm clouds since November; its decisions are
copied here and cited, not re-measured:

- the image, `bitnamilegacy/keycloak:26.1.2-debian-12-r0` at
  `sha256:5a480d09…` — already declared by digest in the catalog;
- the heap cap `-Xms256m -Xmx768m` under a 2Gi limit, as a ConfigMap of the
  chart's own (SUP-925: uncapped, the JVM sized its heap at 70% of the limit and
  was OOMKilled at steady state; at 1Gi it was OOMKilled at boot, SUP-711);
- readiness on `GET /realms/master`, 5 s timeout, 10 s period, threshold 6;
  liveness on the port after 300 s, threshold 12 (SUP-917);
- `_JAVA_OPTIONS=-XX:-UseBASE64Intrinsics`, the CVE-2026-114938 mitigation
  (SUP-896);
- the bootstrap script is a ConfigMap identical in every deployment and every
  per-deployment value reaches it from a Secret (its 0.5.3 lesson); the Job is
  idempotent because the marketplace re-creates Jobs on every reconfigure.

Three things differ, on purpose: a plain Deployment instead of the vendored
bitnami chart (one object to read, one name to exclude); `start` against
PostgreSQL instead of `start-dev` (ADR-010 rejects the development profile); and
the passwords are **derived** from one generated seed rather than equal to it —
the analyst chart uses its `internalSecret` as every password directly. Derived
rather than drawn at render time, because PostgreSQL reads its password only when
it initialises an empty volume: a fresh random password on a reconfigure would be
one the database on the claim has never heard of.

### The realm contract (for the node and the dashboard, stage 2)

| | |
|---|---|
| Issuer (`iss`) | `https://<identityHostname>/realms/cohort` — ConfigMap `…-public`, key `oidcIssuer`; env `COHORT_OIDC_ISSUER` in `node` and `dashboard` |
| Audience (`aud`) | `cohort-console` — key `oidcAudience`; env `COHORT_OIDC_AUDIENCE`. A string, not an array, in tokens for this client |
| Authorized party (`azp`) | `cohort-console` |
| JWKS, inside the namespace | `http://<release>-cohort-agent-identity:8080/realms/cohort/protocol/openid-connect/certs` — env `COHORT_OIDC_JWKS_URL` in `node`. Under the marketplace's release name: `http://cohort-agent-cohort-agent-identity:8080/…` |
| Discovery | `<issuer>/.well-known/openid-configuration`; also answers over the Service, with every URL in it on the public issuer |
| Signing | RS256, Keycloak's realm key; select by `kid` |
| Roles | `realm_access.roles` ⊆ `["viewer", "operator", "officer"]`, composites **already expanded**: an officer's token lists all three, an operator's two, a viewer's one. Nothing else is ever in it — the client is not full-scope and maps exactly these three |
| Access-token claims | `iss aud azp sub sid jti iat exp auth_time typ acr scope preferred_username realm_access` — and **no** `email`, `name` or `resource_access`. Keycloak's admin roles stay out of a bearer token the node never needs them in; e-mail and name stay out by data minimisation, which is open against `docs/adr/ADR-010-operator-console.md` §3.3 (raised on SUP-1390) |
| ID token | adds `email` and `name`, for the dashboard to show; never sent to the node |
| Client | `cohort-console`, confidential, Authorization Code with **PKCE S256 required** (a request without `code_challenge` is refused), no implicit, no password grant, no service account |
| Client credentials in the dashboard | Secret `…-oidc` mounted whole at `/etc/cohort/oidc` (`COHORT_OIDC_DIR`): files `client-id`, `client-secret`, `session-key` (64 hex characters, for the encrypted session cookie) |
| Redirect URIs | `https://<board hostname>/*` only; post-logout the same. The callback path inside it is the dashboard's choice |
| Sign-out | RP-initiated: `end_session_endpoint` from discovery, with `id_token_hint` and a `post_logout_redirect_uri` on the board |
| Lifetimes | access token 5 min; SSO idle 30 min, max 10 h; refresh tokens rotate (`revokeRefreshToken`) |
| Second factor | The realm's browser flow is `cohort-browser`: the built-in browser flow with its conditional OTP step keyed on the realm role `officer` instead of on "OTP configured". An officer without OTP is sent to enrol it before the sign-in completes; operators and viewers are not asked |
| First officer | Created once by the bootstrap Job with `UPDATE_PASSWORD` and `CONFIGURE_TOTP` required, holding `officer` and the realm's own `realm-management/realm-admin`, so they can add people and broker an identity provider in Keycloak's admin console (`https://<identityHostname>/admin/cohort/console/`). Keycloak 26 also asks for a first and last name at that first sign-in (its default user profile) |

### Durability

The database's claim lands on the cluster's default StorageClass. On the Swarm
clouds that is `local-path`, a directory under `/var/lib/rancher/k8s-storage`
on the node VM's LUKS state disk, which sp-vm wipes and re-encrypts on every
boot (measured and read on SUP-1390). The realm therefore survives a Pod restart
and a redeploy and does not survive the VM rebooting: the bootstrap Job then
brings back the realm, its roles, its client, its flow and the first officer —
with their one-time password and enrolment again — and not the people added
since. Keycloak's realm export is the mitigation (ADR-010 item 5).

### Measured on kind (SUP-1390)

kind v1.31, ingress-nginx with TLS in front, a LimitRange of `maxLimitRequestRatio: 1`
and a 100m / 128Mi floor, this chart's render with the pinned image digests:
Keycloak ready in ~76 s at 500m CPU, the bootstrap Job complete in one pass;
the first officer's sign-in walked through `CONFIGURE_TOTP`, `UPDATE_PASSWORD`
and the profile page to a code on the board's redirect URI; the second sign-in
asked for the OTP and nothing else; a viewer was asked for neither. Tokens
verified against the JWKS fetched over the Service. Deleting the database claim
and redeploying brought the realm and the first officer back from the Job alone;
a second Job run on an existing realm changed nothing.

## Rendering it locally

```bash
listing/tests/run.sh          # helm lint, golden renders and the invariants
UPDATE=1 listing/tests/run.sh # after an intended change
```
