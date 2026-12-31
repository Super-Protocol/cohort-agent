#!/usr/bin/env bash
#
# The identity listing's definition, held to the catalog's own suite (schemas at the
# specification revision the catalog pins, the marketplace's expression grammar, base keys
# against this chart, no placeholder digests) and to what only this repository can check
# (`definitions.py`): the chart version it pins, the image allow-list against the render, and
# `evidence.exclude` against the chart's annotations.
#
#   listing/identity/tests/app.sh
#   CATALOG_DIR=../swarm-marketplace-catalog listing/identity/tests/app.sh
#
# The same staging as `listing/tests/app.sh`, for the same reasons; see that file.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cd "$root"

CATALOG_REF="${CATALOG_REF:-ae3ae720c6d6ee6cde100f5c0911b3e67f88ae5e}"
CATALOG_REPO="${CATALOG_REPO:-Super-Protocol/swarm-marketplace-catalog}"
definition=listing/identity/app.yaml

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

stage="$work/stage"
mkdir -p "$stage/apps/cohort-identity" "$stage/apps/tests" "$stage/charts"
cp -r "$catalog/apps/tests/." "$stage/apps/tests/"
cp -r listing/identity/chart "$stage/charts/cohort-identity"

base_ref="${BASE_REF:-origin/main}"
git -C "$stage" init -q
git -C "$stage" config user.email cohort-agent@local
git -C "$stage" config user.name 'listing tests'
if git cat-file -e "${base_ref}:${definition}" 2>/dev/null; then
  git show "${base_ref}:${definition}" > "$stage/apps/cohort-identity/app.yaml"
  pass "version baseline: ${base_ref}"
else
  cp "$definition" "$stage/apps/cohort-identity/app.yaml"
  pass "version baseline: no ${definition} at ${base_ref}; the definition is new"
fi
git -C "$stage" add -A
git -C "$stage" commit -q -m baseline
baseline_commit="$(git -C "$stage" rev-parse HEAD)"
cp "$definition" "$stage/apps/cohort-identity/app.yaml"
git -C "$stage" add -A
git -C "$stage" commit -q --allow-empty -m 'this branch'

if (cd "$stage" && BASE_REF="$baseline_commit" apps/tests/run.sh) > "$work/catalog.log" 2>&1; then
  sed 's/^/        /' "$work/catalog.log"
  pass "apps/tests/run.sh over the definition"
else
  sed 's/^/        /' "$work/catalog.log"
  fail "apps/tests/run.sh over the definition"
fi

note "the listing and this tree agree"
if output=$(python3 "$here/definitions.py" 2>&1); then
  printf '%s\n' "$output"
else
  printf '%s\n' "$output"
  fail "listing/identity/tests/definitions.py"
fi

printf '\n'
if [ "$failures" -ne 0 ]; then
  printf '%s check(s) failed\n' "$failures"
  exit 1
fi
printf 'all checks passed\n'
