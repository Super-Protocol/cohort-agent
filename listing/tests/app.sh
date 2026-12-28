#!/usr/bin/env bash
#
# The listing half of ADR-007 item 5, the half `listing/tests/run.sh` does not
# cover: `app.yaml` and the Lab C version of it.
#
#   listing/tests/app.sh                        # fetch the pinned catalog, validate
#   CATALOG_DIR=../swarm-marketplace-catalog listing/tests/app.sh   # against a checkout
#   CATALOG_REF=<sha-or-branch> listing/tests/app.sh                # another revision
#
# The schema checks are **not reimplemented here**. The marketplace catalog
# already owns them — `apps/tests/run.sh` validates against the specification's
# JSON Schemas at a pinned revision, parses every `{{ … }}` with the
# marketplace's own grammar, checks that a `base` key reaches a value the chart
# declares, and refuses a placeholder digest — and the whole point of running
# them here is that the mirror pull request into that repository cannot fail on
# something this one never checked. A second copy of those checks would drift
# from the first silently, which is exactly what they exist to catch. So this
# script stages `listing/` as the catalog expects to see it and runs the
# catalog's own suite over it.
#
# What is checked here rather than there, because the catalog has no reason to
# know about it:
#
#   * the chart version the listing pins is the chart version in this tree;
#   * every image the chart renders is in the listing's allow-list, and every
#     entry of the allow-list is rendered — an allow-list with an extra entry
#     passes the catalog's schema and fails closed on deployment;
#   * `evidence.exclude` names exactly the pointers the chart annotates with
#     `swarm.io/exclude-evidence-fields`, because the listing page shows the
#     definition's exclusions and the cloud honours the chart's, and a digest
#     displayed beside the wrong exclusion set is worse than one displayed with
#     none (marketplace skill, trap 8);
#   * the pack parameter is sensitive, because a pack outside a sealed parameter
#     travels in the bundle in clear and lands in the evidence snapshot;
#   * the Lab C version differs from the honest one in exactly the fields
#     ADR-007 item 7 allows it to differ in, and says in its own description
#     that it must not be deployed.
#
# Run from anywhere; paths resolve against the repository root.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"

# Super-Protocol/swarm-marketplace-catalog, the revision whose checks this
# listing is held to. Moving it forward is a deliberate act: the catalog pins the
# specification revision in turn, and a definition written against a newer
# specification than the deployed marketplace is refused on upload rather than in
# review.
CATALOG_REF="${CATALOG_REF:-ae3ae720c6d6ee6cde100f5c0911b3e67f88ae5e}"
CATALOG_REPO="${CATALOG_REPO:-Super-Protocol/swarm-marketplace-catalog}"

definition=listing/app.yaml
labc=listing/versions/labc/app.yaml

failures=0
note() { printf '\n\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  ok    %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }

python3 -c 'import yaml' 2>/dev/null ||
  pip install --quiet --disable-pip-version-check 'pyyaml==6.0.3'

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

note "catalog suite"
if [ -n "${CATALOG_DIR:-}" ]; then
  catalog="$(cd "$CATALOG_DIR" && pwd)"
  pass "from $CATALOG_DIR"
else
  curl -sfL --retry 3 --max-time 120 \
    "https://codeload.github.com/${CATALOG_REPO}/tar.gz/${CATALOG_REF}" \
    | tar -xz -C "$work"
  catalog="$(echo "$work"/swarm-marketplace-catalog-*)"
  pass "$CATALOG_REPO @ ${CATALOG_REF:0:7}"
fi

# A tree shaped like the catalog, holding these two definitions and this chart
# and nothing else: the catalog's suite walks `apps/*/app.yaml`, and running it
# over the catalog's own listings here would report other people's debt as this
# repository's.
#
# The Lab C version is staged beside the honest one so that it is held to the
# same schemas, the same expression grammar and the same base-key check, and for
# no other reason: it is never a catalog artefact (ADR-007 item 7 — a public
# listing that disables a privacy control is a bad artefact even labelled), and
# it carries the same `metadata.name` as the honest one because it is a second
# *version* of the same listing rather than a second listing.
stage="$work/stage"
mkdir -p "$stage/apps/cohort-agent" "$stage/apps/cohort-agent-labc" "$stage/apps/tests" "$stage/charts"
cp -r "$catalog/apps/tests/." "$stage/apps/tests/"
cp -r listing/chart "$stage/charts/cohort-agent"

# `versions.py` compares a definition against a baseline revision in git, which
# is the check that a definition whose content changed also changed its version
# (SUP-108). The staged tree is not this repository, so the baseline is staged
# too: each definition as the base revision of THIS branch has it, committed
# first, and the current one on top. Where a file is new the two commits are
# equal and the check passes on a definition that has no history yet, which is
# the truth rather than a skip.
base_ref="${BASE_REF:-origin/main}"
stage_of() { # <source path> <staged path>
  if git cat-file -e "${base_ref}:$1" 2>/dev/null; then
    git show "${base_ref}:$1" > "$2"
  else
    cp "$1" "$2"
  fi
}
git -C "$stage" init -q
git -C "$stage" config user.email cohort-agent@local
git -C "$stage" config user.name 'listing tests'
stage_of "$definition" "$stage/apps/cohort-agent/app.yaml"
stage_of "$labc" "$stage/apps/cohort-agent-labc/app.yaml"
git -C "$stage" add -A
git -C "$stage" commit -q -m baseline
baseline_commit="$(git -C "$stage" rev-parse HEAD)"
cp "$definition" "$stage/apps/cohort-agent/app.yaml"
cp "$labc" "$stage/apps/cohort-agent-labc/app.yaml"
git -C "$stage" add -A
git -C "$stage" commit -q --allow-empty -m 'this branch'
if git cat-file -e "${base_ref}:${definition}" 2>/dev/null; then
  pass "version baseline: ${base_ref}"
else
  pass "version baseline: no ${definition} at ${base_ref}; both definitions are new"
fi

if (cd "$stage" && BASE_REF="$baseline_commit" apps/tests/run.sh) > "$work/catalog.log" 2>&1; then
  sed 's/^/        /' "$work/catalog.log"
  pass "apps/tests/run.sh over both definitions"
else
  sed 's/^/        /' "$work/catalog.log"
  fail "apps/tests/run.sh over both definitions"
fi

note "the listing and this tree agree"
if output=$(python3 "$here/definitions.py" 2>&1); then
  printf '%s\n' "$output"
else
  printf '%s\n' "$output"
  fail "listing/tests/definitions.py"
fi

printf '\n'
if [ "$failures" -ne 0 ]; then
  printf '%s check(s) failed\n' "$failures"
  exit 1
fi
printf 'all checks passed\n'
