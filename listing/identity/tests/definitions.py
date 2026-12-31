#!/usr/bin/env python3
"""What `listing/identity/app.yaml` claims about this tree, checked against this tree.

    listing/identity/tests/definitions.py

1. **The chart version** the listing pins is the version of `listing/identity/chart`.
2. **The image allow-list** is exactly the set of images the chart renders under the listing's
   own values: an image rendered and not listed refuses to start, an entry never rendered is a pin
   nobody is held to.
3. **The exclusions** in `evidence.exclude` are exactly the pointers the chart annotates with
   `swarm.io/exclude-evidence-fields`: the cloud honours the annotations, the listing page shows
   the definition, and nothing else makes the two agree.
4. **Every credential parameter is sensitive**, and the client secret is a secret output.

The render uses the release name the marketplace gives the component, `<app>-<component>`.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]
DEFINITION = ROOT / "listing/identity/app.yaml"
CHART = ROOT / "listing/identity/chart"


def main() -> int:
    problems: list[str] = []
    definition = yaml.safe_load(DEFINITION.read_text())
    chart = yaml.safe_load((CHART / "Chart.yaml").read_text())
    [component] = definition["components"]

    pinned = component["source"]["version"]
    if pinned != chart["version"]:
        problems.append(f"the listing pins chart {pinned}, this tree is {chart['version']}")
    else:
        print(f"  ok    chart version {pinned}")

    values = dict(component["deployment"]["values"]["base"])
    sample = {
        "hostname": "id.example.test", "boardHostname": "board.example.test",
        "secretSeed": "s" * 32, "clientSecret": "c" * 32,
        "firstOfficer": {"username": "officer-a", "email": "a@example.test", "password": "p" * 16},
        "testUsers": {"officer": "o" * 16, "operator": "r" * 16, "viewer": "v" * 16},
    }
    values.update(sample)
    with tempfile.NamedTemporaryFile("w", suffix=".yaml", delete=False) as handle:
        yaml.safe_dump(values, handle)
    release = f"{definition['metadata']['name']}-{component['name']}"
    render = subprocess.run(
        ["helm", "template", release, str(CHART), "--namespace", "ns", "--values", handle.name],
        check=True, capture_output=True, text=True,
    ).stdout
    documents = [d for d in yaml.safe_load_all(render) if isinstance(d, dict)]

    rendered = set()
    annotated: dict[tuple[str, str], set[str]] = {}
    for document in documents:
        template = (document.get("spec") or {}).get("template", {}).get("spec") or {}
        for container in [*(template.get("initContainers") or []), *(template.get("containers") or [])]:
            rendered.add(container["image"].split("@")[0].split(":")[0] if "@" in container["image"] else container["image"].rsplit(":", 1)[0])
        pointers = ((document.get("metadata") or {}).get("annotations") or {}).get("swarm.io/exclude-evidence-fields")
        if pointers:
            annotated[(document["kind"], document["metadata"]["name"])] = set(pointers.split(","))
    declared = {image["name"] for image in component["images"]}
    if rendered != declared:
        problems.append(f"rendered images {sorted(rendered)} != allow-list {sorted(declared)}")
    else:
        print(f"  ok    allow-list = rendered images {sorted(declared)}")

    excluded = {
        (entry["match"]["kind"], entry["match"]["name"]): set(entry["fields"])
        for entry in definition.get("evidence", {}).get("exclude", [])
        if "match" in entry
    }
    if excluded != annotated:
        problems.append(f"evidence.exclude {excluded} != chart annotations {annotated}")
    else:
        print(f"  ok    evidence.exclude = chart annotations {sorted(annotated)}")

    parameters = {p["id"]: p for p in definition["parameters"]}
    for pid in ("secretSeed", "clientSecret", "firstOfficerUsername", "firstOfficerEmail", "firstOfficerPassword",
                "testOfficerPassword", "testOperatorPassword", "testViewerPassword"):
        if not parameters[pid].get("sensitive"):
            problems.append(f"parameter {pid} is not sensitive")
    outputs = {o["id"]: o for o in definition["outputs"]}
    if outputs.get("clientSecretOut", {}).get("type") != "secret":
        problems.append("the client secret is not a secret output")
    for oid, output in outputs.items():
        if output["type"] != "secret" and "params.clientSecret" in output["value"]:
            problems.append(f"output {oid} shows the client secret outside a secret output")
    if not problems:
        print("  ok    credentials are sensitive parameters; the client secret is a secret output")

    if problems:
        print("\n".join(f"  FAIL  {p}" for p in problems))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
