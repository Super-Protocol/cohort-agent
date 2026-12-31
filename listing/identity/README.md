# cohort-identity

The organization's identity provider for the Cohort Agent console, as a marketplace listing of
its own (ADR-010 §1, §6; SUP-1378). Keycloak 26 and its PostgreSQL, realm `cohort`, the
`cohort-console` client and a bootstrap Job, deployed into a cluster space of its own on the same
cloud as the organization's node, with Deployment Evidence of its own.

A separate listing rather than a component of the node's chart, as the merged ADR-010 decides
(*Alternatives considered*): inside the node's digest every Keycloak patch would be a
re-approval by every peer, `idp.evidence_digest` would have nothing to name, and an organization
with its own provider would run a Keycloak it never uses. The chart is the identity component of
#86 (SUP-1390, closed), moved here.

| Path | |
|---|---|
| `app.yaml` | The listing definition, `cohort-identity`. Mirrored into `Super-Protocol/swarm-marketplace-catalog` as `apps/cohort-identity` with the chart as `charts/cohort-identity`, as the node's listing is. |
| `chart/` | The chart. |
| `tests/run.sh` | Lint, goldens and the render invariants. |
| `tests/app.sh` | The definition, held to the catalog's own suite and to `tests/definitions.py`. |

## Parameters and outputs

| Parameter | |
|---|---|
| `hostname` | The identity hostname. Immutable: every token names an issuer on it and the pack pins that issuer. |
| `boardHostname` | The board of the organization this provider serves. `https://<board>/*` is the only redirect URI, web origin and post-logout redirect. |
| `firstOfficerUsername`, `firstOfficerEmail` | The first officer. Sensitive. |
| `firstOfficerPassword` | One-time. Generated if blank. Sensitive. |
| `createTestUsers` | Off by default. On, creates `test-officer`, `test-operator`, `test-viewer` with generated passwords. |
| `secretSeed` | Generated. The administrator's and PostgreSQL's passwords are derived from it, so they are stable across a reconfigure. |
| `clientSecret` | Generated. A parameter of its own, not derived, because it leaves the deployment. |

| Output | Goes to |
|---|---|
| Issuer `https://<hostname>/realms/cohort` | `trust.identityProvider.issuer` |
| Client ID `cohort-console` | `trust.identityProvider.clientId` |
| JWKS `<issuer>/protocol/openid-connect/certs` | the node discovers it from the issuer; listed for the record |
| Deployment Evidence `https://<hostname>/.well-known/swarm-evidence` | `trust.identityProvider.evidence` (ADR-010 §6) |
| Client secret (secret output) | `credentials.oidcClientSecret`, via `tools/make-pack.mjs` (ADR-010 §7.2) |
| First officer's one-time password, test-user passwords (secret outputs) | the people they belong to |

## The realm contract (for the node and the dashboard)

| | |
|---|---|
| Issuer (`iss`) | `https://<hostname>/realms/cohort`. Keycloak runs `kc.sh start` with `KC_HOSTNAME` fixed, so `iss` does not follow the request's Host header (ADR-010 §6) |
| Audience (`aud`) | `cohort-console` (audience mapper). `azp` is `cohort-console` too |
| Signing | RS256, the realm's key; select by `kid` |
| Roles | `realm_access.roles` (the `roles` client scope; `roleClaim` `/realm_access/roles`). Composites **expanded**: an officer's token lists `officer`, `operator`, `viewer`; an operator's `operator`, `viewer`; a viewer's `viewer`. Keycloak adds `default-roles-cohort`, `offline_access`, `uma_authorization`; the three are kept out of `default-roles-cohort` |
| Access-token claims | `iss aud azp sub sid jti iat exp auth_time typ acr scope preferred_username realm_access` — `auth_time` from the `basic` scope (ADR-010 §1.2). **No** `email`, `name` or `resource_access`: the client is not full-scope and maps exactly the three roles (`tests/realm.py`) |
| ID token | adds `email` and `name` for the dashboard to show |
| Client | `cohort-console`, confidential, Authorization Code with **PKCE S256 required**, no implicit flow, no password grant, no service account |
| Lifetimes | access token 5 min; SSO idle 30 min, max 10 h; refresh tokens rotate |
| Second factor | Browser flow `cohort-browser`: the built-in flow with its conditional OTP subflow keyed on the realm role `officer` alone. An officer without OTP enrols it before the sign-in completes; operators and viewers are not asked. The bootstrap checks the subflow's shape on every run |
| `acr` | `"1"` for every sign-in, OTP included: no ACR-to-level mapping is configured, so `actor.acr` does not tell a second factor apart, and the access token carries no `amr` |
| First officer | Created once with `UPDATE_PASSWORD` and `CONFIGURE_TOTP` required, holding `officer` and `realm-management/realm-admin` for realm `cohort` (the admin console at `https://<hostname>/admin/cohort/console/`). Keycloak 26 also asks for a first and last name at the first sign-in |
| Brute force | 5 failures lock the account for 60 s, growing to 15 min |

## Evidence

Two organizations' renders, one with test users and one without, are byte-identical outside the
Secrets and the Ingress host (`tests/run.sh`). The board hostname, the first officer, the test
users and every password reach the pods through Secrets; the bootstrap Job, whose name follows
the realm document and the script, is not collected. The only exclusion is the Ingress host,
declared as a chart annotation and in `evidence.exclude`. There is no subchart, so no
`checksum/*` annotation hashes a namespace or a password — the vendored Bitnami Keycloak chart
did, and five deployments of it on the recording clouds published five digests (SUP-1378).

## Durability, backup and restore

The database's claim (1 Gi) lands on the cluster's default StorageClass. On a Swarm cloud that is
`local-path` on the node VM's state disk, which is wiped and re-encrypted at every VM boot
(SUP-1390): the realm survives a Pod restart and a redeploy, not a VM boot. The bootstrap Job
then brings back the realm, its client, its flow and the first officer — and not the people added
since, nor the realm's signing keys.

**Backup is a PostgreSQL dump**, not a realm export: the realm's signing keys live in the
database, and a partial export does not carry them. Measured on kind (SUP-1378): a `pg_dump -Fc`
of the `keycloak` database, the claim deleted, an empty database initialised, `pg_restore` into
it and Keycloak started on it — the four users and the JWKS came
back, the JWKS byte-identical (both `kid`s unchanged), `test-viewer` and `test-operator` signed in
again, and tokens issued before the restore still
verify. A realm rebuilt without the dump has new keys; the node refuses its tokens until its JWKS
refresh finds the new `kid`, which is the correct failure (ADR-010 §6, Q17).

A published cluster space allows no exec, so a dump on a Swarm cloud is taken in an unpublished
window (`unpublish → dump → reconfigure → publish`).

## Measured on kind (SUP-1378)

kind with ingress-nginx and TLS in front, the `lab-a` case (test users on), the pinned digests:

- Keycloak available in ~3 min at 500m CPU; the bootstrap Job complete in one pass, every
  admin-API call checked, `raise-priority` included.
- Chromium through Keycloak's pages, Authorization Code + PKCE, code exchanged with the client
  secret, the access token verified against the JWKS: `test-viewer` and `test-operator` with a
  password only; `test-officer` sent to enrol TOTP at the first sign-in and asked for the code at
  the second. Roles as above, `auth_time` present, lifetime 300 s, no `email`, `name` or
  `resource_access`.
- An authorize request without PKCE is refused (`Missing parameter: code_challenge_method`), a
  foreign `redirect_uri` answers 400.
- A second Job run over the existing realm changed nothing and passed its flow check.
- The dump-and-restore above.

One bug found this way and fixed: Keycloak 26's browser flow carries two
`conditional-user-configured` conditions, the first in its Organization subflow. #86 deleted the
first match over the whole flow, which removed the Organization one and left the OTP subflow
requiring "holds officer **and** has OTP configured" — an officer without OTP was never asked to
enrol. The script now reads the condition from the OTP subflow and asserts the subflow's shape.
