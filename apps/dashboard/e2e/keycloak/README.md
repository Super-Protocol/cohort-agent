# The realm this console is checked against

`realm-clinic.json` is the Keycloak realm the Clinic runs on the recording cloud,
exported by DevOps on 2026-12-31 (SUP-1378) and committed verbatim. The client
secret is masked in it and it carries no users, which is why it was publishable
in the first place; `keycloak-sign-in.spec.ts` sets a throwaway secret and adds
the three test users before importing it into a throwaway container.

**Brought up to `organization-identity` 0.1.2 (SUP-1384).** The export above is of
0.1.1; 0.1.2 removes `profile` and `email` from the client's scopes, so that no
name and no e-mail reaches an access token (ADR-010 §3.3), and maps
`preferred_username` at the client level instead. The two changes are in the file
now, and they are the two this suite exists to be held to: with `profile` still a
default scope here, the suite passed while the console asked the real realm for
`openid profile` and was refused the **whole** authorization request with
`invalid_scope` — a console nobody could sign in to, found on the stand rather
than here (SUP-1384). What is not reproduced is 0.1.2's `fullScopeAllowed: false`
with the three roles mapped explicitly: this export's `roles` mapper already emits
exactly the flat array the pack points at, and narrowing the scope mappings in a
hand-edited export would be inventing a realm again.

It is here so that the suite's claim is about **this** realm and not about a
realm the suite invented. The four facts that decide whether the node and this
realm agree are all in the file:

| What | Where in the export |
|---|---|
| Confidential client with PKCE S256 required | `clients[cohort-agent].publicClient: false`, `attributes."pkce.code.challenge.method": "S256"` |
| `aud` contains `cohort-agent` | the `audience` protocol mapper, `access.token.claim: true` |
| The three roles as a flat `roles` array | the `roles` protocol mapper, `claim.name: roles`, `multivalued: true` |
| `auth_time` in the **access** token | `basic` in `defaultClientScopes` |
| No name or e-mail in any token | `profile` and `email` are **not** in `defaultClientScopes` or `optionalClientScopes`, so asking for either is `invalid_scope` |
| `preferred_username` in every token | the `username` protocol mapper, `access.token.claim: true` |

The pack a deployment of the Cohort Agent carries therefore names
`roleClaim: "/roles"` for these organizations, not the `/realm_access/roles` the
schema defaults to (ADR-010 §1.3: the claim is a JSON pointer precisely because
providers disagree about the shape).

Re-export it with Keycloak's **partial** export — realm settings, roles, clients
and their mappers — and never with users: a full export carries credentials.
