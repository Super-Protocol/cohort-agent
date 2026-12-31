# The realm this console is checked against

`realm-clinic.json` is the Keycloak realm the Clinic runs on the recording cloud,
exported by DevOps on 2026-12-31 (SUP-1378) and committed verbatim. The client
secret is masked in it and it carries no users, which is why it was publishable
in the first place; `keycloak-sign-in.spec.ts` sets a throwaway secret and adds
the three test users before importing it into a throwaway container.

It is here so that the suite's claim is about **this** realm and not about a
realm the suite invented. The four facts that decide whether the node and this
realm agree are all in the file:

| What | Where in the export |
|---|---|
| Confidential client with PKCE S256 required | `clients[cohort-agent].publicClient: false`, `attributes."pkce.code.challenge.method": "S256"` |
| `aud` contains `cohort-agent` | the `audience` protocol mapper, `access.token.claim: true` |
| The three roles as a flat `roles` array | the `roles` protocol mapper, `claim.name: roles`, `multivalued: true` |
| `auth_time` in the **access** token | `basic` in `defaultClientScopes` |

The pack a deployment of the Cohort Agent carries therefore names
`roleClaim: "/roles"` for these organizations, not the `/realm_access/roles` the
schema defaults to (ADR-010 §1.3: the claim is a JSON pointer precisely because
providers disagree about the shape).

Re-export it with Keycloak's **partial** export — realm settings, roles, clients
and their mappers — and never with users: a full export carries credentials.
