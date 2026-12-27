#!/usr/bin/env python3
"""Filter a multi-document Helm render by `kind`, without parsing YAML.

A YAML parser would be the obvious tool and is deliberately not used: this runs
in a job that installs Helm and nothing else, and the checks it feeds are text
checks. Splitting on a document separator and reading the top-level `kind:` is
all that is needed, and it cannot disagree with what the next check greps for.

    helm template … | documents.py --drop-kind Secret
"""

from __future__ import annotations

import argparse
import sys


def documents(text: str) -> list[str]:
    """Split on the document separator, keeping each document's own text."""
    chunks: list[list[str]] = [[]]
    for line in text.splitlines(keepends=True):
        if line.rstrip("\n") == "---":
            chunks.append([])
            continue
        chunks[-1].append(line)
    return ["".join(chunk) for chunk in chunks]


def kind_of(document: str) -> str | None:
    for line in document.splitlines():
        if line.startswith("kind:"):
            return line.split(":", 1)[1].strip()
    return None


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--drop-kind", action="append", default=[], metavar="KIND")
    parser.add_argument("--keep-kind", action="append", default=[], metavar="KIND")
    args = parser.parse_args(argv)

    kept = []
    for document in documents(sys.stdin.read()):
        if not document.strip():
            continue
        kind = kind_of(document)
        if kind in args.drop_kind:
            continue
        if args.keep_kind and kind not in args.keep_kind:
            continue
        kept.append(document)

    sys.stdout.write("---\n".join(kept))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
