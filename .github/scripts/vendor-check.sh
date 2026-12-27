#!/usr/bin/env bash
#
# The verifier library is vendored from the INTERNAL swarm-cloud monorepo until
# it is published as @super-protocol/swarm-attestation (SUP-1259). This script
# checks the copy against upstream at the commit VENDOR_SOURCE.json records.
#
# It *skips with a visible notice* rather than failing when it cannot read
# upstream: a pull request from a fork never gets repository secrets, and a
# contributor must not see a red check for a file they did not touch
# (ADR-002, ADR-007 item 3).
set -euo pipefail

vendor_dir='packages/vendor/swarm-attestation'
source_file="${vendor_dir}/VENDOR_SOURCE.json"

notice() { echo "::notice title=Vendor check skipped::$1"; }
fail() { echo "::error title=Vendor check::$1"; exit 1; }

[[ -f "${source_file}" ]] || fail "${source_file} is missing"

repo=$(jq -r '.repo' "${source_file}")
commit=$(jq -r '.commit' "${source_file}")
path=$(jq -r '.path' "${source_file}")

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

git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "${UPSTREAM_TOKEN}" | base64 -w0)" \
  clone --no-checkout --filter=blob:none "https://github.com/${repo}.git" "${work}/upstream" \
  || notice "could not clone ${repo}; the copy was not compared"

if [[ ! -d "${work}/upstream" ]]; then exit 0; fi

git -C "${work}/upstream" sparse-checkout set --no-cone "${path}"
git -C "${work}/upstream" checkout "${commit}"

if ! diff -ru "${work}/upstream/${path}/src" "${vendor_dir}/src" > "${work}/diff.txt"; then
  echo '::group::diff against upstream'
  cat "${work}/diff.txt"
  echo '::endgroup::'
  fail "${vendor_dir}/src differs from ${repo}@${commit}:${path}/src"
fi

echo "vendored verifier matches ${repo}@${commit}"
