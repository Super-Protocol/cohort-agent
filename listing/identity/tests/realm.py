#!/usr/bin/env python3
"""The access token carries the username and the three roles, and nothing else personal.

    helm template … | listing/identity/tests/realm.py

The access token is the credential the dashboard forwards to the node on every
console request. With Keycloak's defaults the first officer's token carried
their e-mail address, their full name and nineteen `realm-management` roles
(measured on kind, SUP-1390), because the officer also administers the realm and
a full-scope client copies every role a user holds into the token — Keycloak's
admin authority, in a bearer token the console never needs it in.

Note: the e-mail half of this is open against the merged
`docs/adr/ADR-010-operator-console.md`, whose §3.3 keeps "the display name and
e-mail the token carried" for the console's history screen (raised on SUP-1390).
The role half is not. The realm document prevents that in four places, and this reads
each of them out of the bootstrap ConfigMap as rendered — the bytes a deployment
applies — so a later edit cannot quietly undo one:

1. `cohort-console` is **not full-scope**, and its scope mappings are exactly the
   realm roles `viewer`, `operator` and `officer`: no client role, so no
   `resource_access` and no `realm-management` audience;
2. its client scopes are `acr`, `basic` and `roles` and nothing else — no
   `profile`, no `email`, no optional scope a request could ask for;
3. of its own mappers, only the audience and the username reach the access
   token; e-mail and name are ID-token-only;
4. the realm grants no client-scope mappings and no default role beyond the
   three, which would reach the token the same way.
"""
from __future__ import annotations

import json
import sys

import yaml

CLIENT = "cohort-console"
ROLES = {"viewer", "operator", "officer"}
SCOPES = {"acr", "basic", "roles"}
ACCESS_TOKEN_MAPPERS = {"oidc-audience-mapper": None, "oidc-usermodel-attribute-mapper": "username"}


def main() -> int:
    realm = None
    for document in yaml.safe_load_all(sys.stdin.read()):
        if (
            isinstance(document, dict)
            and document.get("kind") == "ConfigMap"
            and document["metadata"]["name"].endswith("-identity-bootstrap")
        ):
            realm = json.loads(document["data"]["realm.json"])
    if realm is None:
        print("the render carries no identity bootstrap ConfigMap")
        return 1

    problems: list[str] = []
    clients = [c for c in realm.get("clients", []) if c.get("clientId") == CLIENT]
    if len(clients) != 1:
        print(f"the realm document declares {len(clients)} clients named {CLIENT}")
        return 1
    client = clients[0]

    if client.get("fullScopeAllowed") is not False:
        problems.append(f"{CLIENT} is full-scope: every role a user holds, realm-management included, reaches the token")
    mapped = [m for m in realm.get("scopeMappings", []) if m.get("client") == CLIENT]
    roles = {role for m in mapped for role in m.get("roles", [])}
    if roles != ROLES:
        problems.append(f"{CLIENT} maps the realm roles {sorted(roles)}, not exactly {sorted(ROLES)}")
    if realm.get("clientScopeMappings"):
        problems.append("the realm maps client roles into a scope: they would reach resource_access")

    default_scopes = set(client.get("defaultClientScopes", []))
    if default_scopes != SCOPES:
        problems.append(f"{CLIENT} has the default scopes {sorted(default_scopes)}, not exactly {sorted(SCOPES)}")
    if client.get("optionalClientScopes"):
        problems.append(f"{CLIENT} offers optional scopes {client['optionalClientScopes']}: a request could add them")

    for mapper in client.get("protocolMappers", []):
        config = mapper.get("config", {})
        if config.get("access.token.claim") != "true":
            continue
        kind = mapper.get("protocolMapper")
        if kind not in ACCESS_TOKEN_MAPPERS:
            problems.append(f"mapper {mapper.get('name')!r} ({kind}) writes into the access token")
        elif ACCESS_TOKEN_MAPPERS[kind] and config.get("user.attribute") != ACCESS_TOKEN_MAPPERS[kind]:
            problems.append(
                f"mapper {mapper.get('name')!r} writes the user attribute {config.get('user.attribute')!r} into the access token"
            )

    default_roles = realm.get("defaultRole", {}).get("composites", {})
    if default_roles.get("client"):
        problems.append("the realm's default role carries client roles")

    if problems:
        print("\n".join(problems))
        return 1
    print(f"{CLIENT}: not full-scope, roles {sorted(ROLES)}, scopes {sorted(SCOPES)}, access token = audience + username")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
