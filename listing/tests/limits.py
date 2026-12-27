#!/usr/bin/env python3
"""Every container a render produces is admissible on a cluster space.

A cluster space is created with a LimitRange the cloud writes itself
(`clusterPlacement.enforceResourceLimits`, on by default):

    type: Container
    min:                  { cpu: 100m, memory: 128Mi }
    maxLimitRequestRatio: { cpu: 1,    memory: 1 }

Three rules follow, and a container breaking any of them is refused at
admission, so the Pod never exists:

    1. cpu and memory, request and limit alike, are at least the floor;
    2. request equals limit, because the ratio is 1;
    3. both are declared — a container that declares neither is given a limit of
       50% and a request of 25% of the space's max, and a ratio of 2 is refused
       by the same LimitRange that filled them in.

This is checked against the render and not against `values.yaml`, because a
listing patch that lowers a request is the same outage and only the render sees
it. The first render of this chart broke rule 2 and was found by deploying it:
`FailedCreate … cpu max limit to request ratio per Container is 1, but provided
ratio is 5` on cohort-dev, 2026-12-27.

    helm template … | limits.py
"""

from __future__ import annotations

import sys

import yaml

MIN_CPU_MILLICORES = 100
MIN_MEMORY_MIB = 128


def cpu_millicores(value: object) -> float:
    text = str(value)
    return float(text[:-1]) if text.endswith("m") else float(text) * 1000


def memory_mib(value: object) -> float:
    text = str(value)
    units = {"Ki": 1 / 1024, "Mi": 1, "Gi": 1024, "Ti": 1024 * 1024}
    for suffix, factor in units.items():
        if text.endswith(suffix):
            return float(text[: -len(suffix)]) * factor
    return float(text) / (1024 * 1024)


def containers(document: dict) -> list[dict]:
    """The containers one rendered object carries, wherever it keeps them."""
    if document.get("kind") == "Pod":
        spec = document.get("spec", {})
    else:
        spec = document.get("spec", {}).get("template", {}).get("spec", {})
    return [*spec.get("initContainers", []), *spec.get("containers", [])]


def main() -> int:
    problems: list[str] = []
    checked = 0

    for document in yaml.safe_load_all(sys.stdin.read()):
        if not isinstance(document, dict):
            continue
        for container in containers(document):
            name = f"{document.get('kind')}/{document.get('metadata', {}).get('name')}:{container.get('name')}"
            resources = container.get("resources") or {}
            requests, limits = resources.get("requests"), resources.get("limits")
            if not requests or not limits:
                problems.append(f"{name}: declares no {'requests' if not requests else 'limits'}")
                continue
            checked += 1
            for key, convert, floor, unit in (
                ("cpu", cpu_millicores, MIN_CPU_MILLICORES, "m"),
                ("memory", memory_mib, MIN_MEMORY_MIB, "Mi"),
            ):
                if key not in requests or key not in limits:
                    problems.append(f"{name}: {key} is missing from requests or limits")
                    continue
                request, limit = convert(requests[key]), convert(limits[key])
                if request != limit:
                    problems.append(f"{name}: {key} request {requests[key]} is not its limit {limits[key]}")
                if min(request, limit) < floor:
                    problems.append(f"{name}: {key} is below the {floor}{unit} floor")

    for problem in problems:
        sys.stdout.write(f"{problem}\n")
    if problems:
        return 1
    sys.stdout.write(f"{checked} container(s) admissible\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
