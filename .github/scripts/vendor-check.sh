#!/usr/bin/env bash
#
# The verifier library is vendored from the INTERNAL swarm-cloud monorepo until
# it is published as @super-protocol/swarm-attestation (SUP-1259). This script
# checks the copy against upstream at the commit VENDOR_SOURCE.json records.
#
# It *skips with a visible notice* rather than failing when it cannot read
# upstream: a pull request from a fork never gets repository secrets, and a
# contributor must not see a red check for a file they did not touch
# (ADR-002, ADR-007 item 3). A skip is always loud — a silent pass here would be
# a check that says "the copy matches upstream" without having looked.
set -euo pipefail

vendor_dir='packages/vendor/swarm-attestation'
source_file="${vendor_dir}/VENDOR_SOURCE.json"

notice() { echo "::notice title=Vendor check skipped::$1"; }
fail() { echo "::error title=Vendor check::$1"; exit 1; }

[[ -f "${source_file}" ]] || fail "${source_file} is missing"

repo=$(jq -r '.repo' "${source_file}")
commit=$(jq -r '.commit' "${source_file}")
path=$(jq -r '.path' "${source_file}")

if [[ ${#commit} -ne 40 ]]; then
  fail "VENDOR_SOURCE.json records \"${commit}\"; an abbreviated commit is ambiguous, record the full 40-character sha"
fi

if [[ ! -d "${vendor_dir}/src" ]]; then
  notice "no vendored copy yet; ${vendor_dir}/src is added by SUP-1242"
  exit 0
fi

if [[ -z "${UPSTREAM_TOKEN:-}" ]]; then
  notice "no token for the INTERNAL upstream ${repo}; the copy was not compared"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT

# The credential has to live in the clone's own config, not only on the clone
# command: with --filter=blob:none the checkout below fetches the blobs in a
# second round trip, and an unauthenticated one against an INTERNAL repository
# fails. `git clone -c` writes the header into .git/config, so every later fetch
# in this clone carries it.
header="AUTHORIZATION: basic $(printf 'x-access-token:%s' "${UPSTREAM_TOKEN}" | base64 -w0)"
if ! git -c "http.https://github.com/.extraheader=${header}" \
  clone --no-checkout --filter=blob:none \
  --config "http.https://github.com/.extraheader=${header}" \
  "https://github.com/${repo}.git" "${work}/upstream" 2> "${work}/clone.log"; then
  echo '::group::clone output'
  sed -e 's/basic [A-Za-z0-9+/=]*/basic ***/g' "${work}/clone.log"
  echo '::endgroup::'
  fail "could not clone ${repo}; the token is present but the copy was not compared"
fi

git -C "${work}/upstream" sparse-checkout set --no-cone "${path}"
git -C "${work}/upstream" checkout "${commit}"

if [[ ! -d "${work}/upstream/${path}/src" ]]; then
  fail "${repo}@${commit} has no ${path}/src; VENDOR_SOURCE.json points at nothing"
fi

if ! diff -ru "${work}/upstream/${path}/src" "${vendor_dir}/src" > "${work}/diff.txt"; then
  echo '::group::diff against upstream'
  cat "${work}/diff.txt"
  echo '::endgroup::'
  fail "${vendor_dir}/src differs from ${repo}@${commit}:${path}/src"
fi

echo "vendored verifier matches ${repo}@${commit}"
