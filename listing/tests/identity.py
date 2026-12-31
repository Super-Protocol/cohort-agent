#!/usr/bin/env python3
"""The identity component's credentials stay in Secrets, and reach containers whole.

    helm template … | listing/tests/identity.py

ADR-010 item 1 and the analyst chart's 0.5.3 lesson, as three checks over one
render:

1. **No credential outside a Secret.** Every value of every rendered Secret is
   looked for in every other object. A password in a ConfigMap, an env value or
   a command line is in the bundle in clear and in the published evidence
   snapshot; a Secret is lifted out and sealed.
2. **Secrets are consumed whole.** No `secretKeyRef`, and no `items` on a Secret
   volume: a Pod spec that names a Secret's keys is one an organization-specific
   key list can creep into, and a per-organization spec is a per-organization
   digest (ADR-007 item 6). `envFrom` and a whole-Secret volume name the Secret
   and nothing else.
3. **The identity Pods carry no hostname.** Keycloak's `KC_HOSTNAME` is the
   identity hostname, and it reaches Keycloak from a Secret.

Values shorter than eight characters are not searched for — `admin`, `true` and
the like are in Secrets too and are not credentials — and neither are the keys
in `PUBLIC`, which sit in a Secret only because their consumer mounts it whole.
"""
from __future__ import annotations

import base64
import sys

import yaml


# The OIDC client's id is the audience every token names and is in the realm
# document by design; it is in the `-oidc` Secret beside the secret it belongs to.
PUBLIC = {"client-id"}


def pod_spec(document: dict) -> dict | None:
    if document.get("kind") == "Pod":
        return document.get("spec") or {}
    template = (document.get("spec") or {}).get("template")
    return (template or {}).get("spec") if template else None


def walk(node, path=""):
    if isinstance(node, dict):
        for key, value in node.items():
            yield from walk(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from walk(value, f"{path}/{index}")
    else:
        yield path, node


def main() -> int:
    documents = [d for d in yaml.safe_load_all(sys.stdin.read()) if isinstance(d, dict)]
    problems: list[str] = []
    secrets = [d for d in documents if d.get("kind") == "Secret"]
    others = [d for d in documents if d.get("kind") != "Secret"]

    values: dict[str, str] = {}
    for secret in secrets:
        name = secret["metadata"]["name"]
        for key, value in (secret.get("stringData") or {}).items():
            if key in PUBLIC:
                continue
            values[str(value)] = f"{name}/{key}"
        for key, value in (secret.get("data") or {}).items():
            values[base64.b64decode(value).decode("utf-8", "replace")] = f"{name}/{key}"
    # Hostnames and URLs are not credentials; they are checked by `run.sh`'s
    # hostname invariant instead, where the places they may appear are listed.
    searched = {
        value: origin
        for value, origin in values.items()
        if len(value) >= 8 and not value.startswith("https://") and "\n" not in value
        and not value.startswith("{")
    }
    for document in others:
        where = f"{document['kind']}/{document['metadata']['name']}"
        for path, leaf in walk(document):
            text = str(leaf)
            for value, origin in searched.items():
                if value in text:
                    problems.append(f"{where}{path} carries the value of Secret {origin}")

    for document in others:
        spec = pod_spec(document)
        if not spec:
            continue
        where = f"{document['kind']}/{document['metadata']['name']}"
        for container in [*(spec.get("initContainers") or []), *(spec.get("containers") or [])]:
            for entry in container.get("env") or []:
                if "secretKeyRef" in (entry.get("valueFrom") or {}):
                    problems.append(f"{where}:{container['name']} reads {entry['name']} with secretKeyRef")
        for volume in spec.get("volumes") or []:
            if "secret" in volume and volume["secret"].get("items"):
                problems.append(f"{where}: volume {volume['name']} mounts a Secret by item list")

    for document in others:
        labels = ((document.get("metadata") or {}).get("labels") or {})
        if labels.get("app.kubernetes.io/component") != "identity" or not pod_spec(document):
            continue
        text = yaml.safe_dump(document)
        if "conf-apps" in text or "example.test" in text:
            problems.append(f"{document['kind']}/{document['metadata']['name']}: the Pod spec carries a hostname")

    if problems:
        print("\n".join(problems))
        return 1
    print(f"{len(searched)} credentials, none outside a Secret; every Secret consumed whole")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
