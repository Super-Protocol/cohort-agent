#!/usr/bin/env python3
"""What `app.yaml` claims about this tree, checked against this tree.

    listing/tests/definitions.py

The catalog's own suite (`listing/tests/app.sh`) says the definitions are
schema-valid, that every `{{ … }}` parses, that a `base` key reaches a value the
chart declares and that no digest is a placeholder. None of that can say whether
the numbers in it are the numbers of the thing it is pinning, and that is what
breaks a listing in the one way the evidence exists to prevent:

1. **The chart version.** A listing pinning a version the chart repository does
   not hold yet deploys nothing; one pinning an older published version deploys
   something other than what this tree was reviewed as.
2. **The image allow-list.** The marketplace rewrites every rendered image to the
   digest the listing declares and fails closed on one it does not. An image the
   chart renders and the listing omits is a deployment that refuses to start; an
   entry the chart never renders is a pin nobody is held to, and it reads on the
   listing page as a declaration about software the deployment does not run.
3. **The exclusions.** The cloud honours the chart's
   `swarm.io/exclude-evidence-fields` annotations; the listing page shows the
   definition's `evidence.exclude`. They are two statements of one fact, read by
   two different parties, and nothing but this makes them agree. A digest shown
   beside the wrong exclusion set answers the only question worth asking about it
   wrongly (marketplace skill, trap 8).
4. **The session.** A node that is not told which session it is in files its
   receipts under one of its own, and `verify --from` can then merge only the
   host it resolved the id from. Nothing but the rendered Pod says whether this
   listing version sets it (SUP-1293).
5. **The Lab C version.** ADR-007 item 7 allows it to differ from the honest
   version in its version, its title, its description and its image digests. If
   it ever differs in anything else, the storyboard's claim — same application,
   one line changed, refused for the line — stops being true, and the scene
   becomes a demonstration of two different applications being different.

The render here uses release name `cohort-agent-cohort-agent`, because that is
the name the marketplace gives this component's Helm release: `<app
name>-<component name>`. Object names come from it, and `evidence.exclude`
matches on object names, so a check rendered under any other release name
compares the wrong strings — which is exactly what happened before a real
deployment was measured, and is the reason this value is taken from a published
snapshot rather than from the renderer's no-prefix fallback.
"""

from __future__ import annotations

import json
import pathlib
import re
import subprocess
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHART = ROOT / "listing" / "chart"
DEFINITION = ROOT / "listing" / "app.yaml"
LABC = ROOT / "listing" / "versions" / "labc" / "app.yaml"
PACK = ROOT / "listing" / "tests" / "cases" / "pack-clinic.json"

# The release name the marketplace uses, and therefore the prefix of every object
# name `evidence.exclude` refers to. `<app name>-<component name>`, which for this
# listing is `cohort-agent-cohort-agent`.
#
# Read off a published Deployment Evidence snapshot (SUP-1251, `cohort-rec-a`,
# `app.kubernetes.io/instance: cohort-agent-cohort-agent`), not inferred from the
# renderer: `releaseNameFor` in `libs/marketplace-spec` falls back to the bare
# component name when no prefix is configured, and reading only that is how the
# first version of this file came to check exclusion names that matched nothing.
RELEASE = "cohort-agent-cohort-agent"

# What the Lab C version is allowed to say differently (ADR-007 item 7).
LABC_MAY_DIFFER = {
    ("metadata", "version"),
    ("metadata", "title"),
    ("metadata", "description"),
    ("evidence", "expectedDigest"),
}

problems: list[str] = []
checks = 0


def ok(message: str) -> None:
    global checks
    checks += 1
    print(f"  ok    {message}")


def bad(message: str) -> None:
    problems.append(message)
    print(f"  FAIL  {message}")


def fixture_values(definition: dict) -> tuple[dict, str]:
    """The listing's own `base`, with every `{{ params.x }}` given a fixture answer.

    The answers are deliberately the shapes an operator would really give — two
    hostnames and a comma-separated peer list — because the point is to render
    what this listing renders, not what the chart can render.
    """
    answers = {
        "hostname": "clinic.conf-apps.example.test",
        "dashboardHostname": "clinic-board.conf-apps.example.test",
        "boardPeerStatusUrls": "https://pharma.conf-apps.example.test/public/status",
        "boardOrder": "pharma.conf-apps.example.test,clinic.conf-apps.example.test",
        "organizationPack": "__PACK__",
        "identityHostname": "clinic-id.conf-apps.example.test",
        "identitySecret": "FIXTURE-clinic-identity-seed-not-a-secret",
        "firstOfficerUsername": "clinic.officer",
        "firstOfficerEmail": "officer@clinic.example.test",
        "firstOfficerPassword": "FIXTURE-one-time-clinic",
    }

    def resolve(node):
        if isinstance(node, dict):
            return {key: resolve(value) for key, value in node.items()}
        if isinstance(node, list):
            return [resolve(value) for value in node]
        if isinstance(node, str):
            def one(match: re.Match[str]) -> str:
                reference = match.group(1).strip()
                if not reference.startswith("params."):
                    raise SystemExit(f"unexpected expression in base values: {reference}")
                name = reference.split(".", 1)[1]
                if name not in answers:
                    raise SystemExit(f"no fixture answer for parameter {name}")
                return answers[name]

            return re.sub(r"{{(.*?)}}", one, node)
        return node

    base = resolve(definition["components"][0]["deployment"]["values"]["base"])
    pack_placeholder = base.pop("organizationPack", None)
    if pack_placeholder != "__PACK__":
        raise SystemExit("base values no longer pass the pack straight through")
    return base, answers["hostname"]


def render(definition: dict) -> list[dict]:
    values, _ = fixture_values(definition)
    out = subprocess.run(
        [
            "helm", "template", RELEASE, str(CHART),
            "--namespace", "cohort-agent",
            "--values", "/dev/stdin",
            "--set-file", f"organizationPack={PACK}",
            "--include-crds", "--skip-tests",
        ],
        input=yaml.safe_dump(values),
        capture_output=True,
        text=True,
    )
    if out.returncode != 0:
        raise SystemExit(f"the listing's own values do not render:\n{out.stderr}")
    return [doc for doc in yaml.safe_load_all(out.stdout) if doc]


def rendered_images(documents: list[dict]) -> set[str]:
    found: set[str] = set()
    for document in documents:
        spec = ((document.get("spec") or {}).get("template") or {}).get("spec") or {}
        for container in (spec.get("containers") or []) + (spec.get("initContainers") or []):
            found.add(container["image"])
    return found


def container_env(documents: list[dict], container: str) -> dict[str, str]:
    """The literal environment of one container of the rendered Pod.

    Entries that come from a ConfigMap or a Secret are left out: this is for
    reading what the *spec* carries, which is also what the evidence digest is
    taken over.
    """
    for document in documents:
        spec = ((document.get("spec") or {}).get("template") or {}).get("spec") or {}
        for found in spec.get("containers") or []:
            if found["name"] != container:
                continue
            return {
                entry["name"]: entry["value"]
                for entry in found.get("env") or []
                if "value" in entry
            }
    raise SystemExit(f"the listing's values render no container named {container}")


def annotated_exclusions(documents: list[dict]) -> list[dict]:
    entries = []
    for document in documents:
        annotations = (document.get("metadata") or {}).get("annotations") or {}
        pointers = annotations.get("swarm.io/exclude-evidence-fields")
        if not pointers:
            continue
        entries.append(
            {
                "match": {"kind": document["kind"], "name": document["metadata"]["name"]},
                "fields": pointers.split(","),
            }
        )
    return entries


def flatten(node, prefix: tuple = ()):
    if isinstance(node, dict):
        for key, child in node.items():
            yield from flatten(child, prefix + (key,))
    elif isinstance(node, list):
        for index, child in enumerate(node):
            yield from flatten(child, prefix + (index,))
    else:
        yield prefix, node


def main() -> int:
    definition = yaml.safe_load(DEFINITION.read_text())
    labc = yaml.safe_load(LABC.read_text())
    chart_version = (yaml.safe_load((CHART / "Chart.yaml").read_text()) or {})["version"]

    print()
    print("\033[1mthe chart the listing pins is the chart in this tree\033[0m")
    for name, document in (("app.yaml", definition), ("versions/labc", labc)):
        pinned = document["components"][0]["source"]["version"]
        if pinned == chart_version:
            ok(f"{name} pins chart {pinned}")
        else:
            bad(f"{name} pins chart {pinned}, this tree holds {chart_version}")

    print()
    print("\033[1mthe image allow-list is exactly what the chart renders\033[0m")
    for name, document in (("app.yaml", definition), ("versions/labc", labc)):
        declared = {
            f"{image['name']}@{image['digest']}"
            for image in document["components"][0].get("images", [])
        }
        drawn = rendered_images(render(document))
        if declared == drawn:
            ok(f"{name}: {len(declared)} images, all of them rendered")
        else:
            for extra in sorted(declared - drawn):
                bad(f"{name} declares {extra}, which the chart does not render")
            for missing in sorted(drawn - declared):
                bad(f"{name} renders {missing}, which it does not declare")

    print()
    print("\033[1mevidence.exclude mirrors the chart's annotations\033[0m")
    for name, document in (("app.yaml", definition), ("versions/labc", labc)):
        declared = document.get("evidence", {}).get("exclude", [])
        annotated = annotated_exclusions(render(document))
        key = lambda entry: (entry["match"]["kind"], entry["match"]["name"])
        if sorted(declared, key=key) == sorted(annotated, key=key):
            ok(f"{name}: {len(declared)} exclusions, each annotated on the object that carries it")
        else:
            bad(f"{name}: the definition and the chart disagree about what is excluded")
            print(f"        definition: {json.dumps(sorted(declared, key=key))}")
            print(f"        chart:      {json.dumps(sorted(annotated, key=key))}")

    print()
    print("\033[1mthe pack is sensitive\033[0m")
    for name, document in (("app.yaml", definition), ("versions/labc", labc)):
        pack = next(p for p in document["parameters"] if p["id"] == "organizationPack")
        if pack.get("sensitive") is True:
            ok(f"{name}: organizationPack is sealed and kept out of the snapshot")
        else:
            bad(f"{name}: organizationPack is not sensitive — the officer's pack would travel in clear")

    print()
    print("\033[1mthe session a receipt bundle is merged by\033[0m")
    # `verify --from <hostnames>` resolves the session from the first host it is
    # given and then asks every other host for a manifest under that same id
    # (`apps/verify/src/verify/fetch.ts`). Unset, the node files its receipts
    # under `s-<organization>`, so each organization publishes a session of its
    # own, the other hosts answer 404 and the merged bundle is one node — which
    # can never carry the Deployment Evidence or the policy set of anybody else,
    # because each of those travels in its own node's part (SUP-1293). Both
    # versions have to name the same session, Lab C included: the bundle that
    # shows it refused is missing the refused node otherwise.
    sessions: dict[str, str] = {}
    for name, document in (("app.yaml", definition), ("versions/labc", labc)):
        value = container_env(render(document), "node").get("COHORT_SESSION_ID", "")
        sessions[name] = value
        if value:
            ok(f"{name}: the node renders COHORT_SESSION_ID={value}")
        else:
            bad(
                f"{name}: sessionId is unset, so this deployment files its receipts under "
                "s-<organization> and no two organizations can be merged into one bundle"
            )
    if all(sessions.values()) and len(set(sessions.values())) == 1:
        ok("both versions publish their part of the same session")
    elif all(sessions.values()):
        bad(
            "the two versions name different sessions "
            f"({sessions['app.yaml']} and {sessions['versions/labc']}), so a bundle cannot hold both"
        )

    print()
    print("\033[1mthe Lab C version differs only where ADR-007 item 7 allows\033[0m")
    honest = dict(flatten(definition))
    patched = dict(flatten(labc))
    image_paths = {
        path
        for path in honest.keys() | patched.keys()
        if (path[:1] == ("components",) and "digest" in path) or path[-1:] == ("digest",)
    }
    unexpected = []
    for path in sorted(honest.keys() | patched.keys(), key=lambda p: tuple(map(str, p))):
        if honest.get(path) == patched.get(path):
            continue
        if path in image_paths or path in LABC_MAY_DIFFER:
            continue
        unexpected.append(path)
    if unexpected:
        for path in unexpected:
            bad(
                "versions/labc differs at "
                + ".".join(str(part) for part in path)
                + f": {honest.get(path)!r} vs {patched.get(path)!r}"
            )
    else:
        ok("version, title, description and the image digests, and nothing else")

    if labc["metadata"]["name"] != definition["metadata"]["name"]:
        bad("versions/labc is a second listing, not a second version of this one")
    else:
        ok(f"both are versions of {definition['metadata']['name']}")

    if labc["metadata"]["version"].split("-")[0] != definition["metadata"]["version"]:
        bad(
            f"versions/labc is {labc['metadata']['version']}, which is not a prerelease of "
            f"{definition['metadata']['version']}"
        )
    else:
        ok(f"{labc['metadata']['version']} is a prerelease of {definition['metadata']['version']}")

    print()
    print("\033[1mthe Lab C version says what it is\033[0m")
    # The title carries it because the title is what a deployment form shows; the
    # description carries it because the title is truncated on a card.
    if "[demo:" in labc["metadata"]["title"]:
        ok(f"title: {labc['metadata']['title']}")
    else:
        bad("versions/labc has no demo marker in its title")
    if re.search(r"do not deploy|not for deployment|never deploy", labc["metadata"]["description"], re.I):
        ok("description says it must not be deployed")
    else:
        bad("versions/labc does not say in its description that it must not be deployed")

    honest_digest = definition.get("evidence", {}).get("expectedDigest")
    patched_digest = labc.get("evidence", {}).get("expectedDigest")
    if honest_digest and patched_digest and honest_digest == patched_digest:
        bad("both versions declare the same expectedDigest, and they run different images")
    elif honest_digest or patched_digest:
        ok("the two versions declare different evidence digests")

    print()
    if problems:
        print(f"{len(problems)} check(s) failed")
        return 1
    print(f"{checks} check(s) passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
