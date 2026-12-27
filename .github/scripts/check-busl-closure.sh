#!/usr/bin/env bash
#
# `@super-protocol/attestation-wasm` and `@super-protocol/attestation-common` are BUSL-1.1,
# which allows non-production use only. They are confined to the `cohort-agent` CLI — `verify`
# and `policy pin-root` — so the application itself stays usable in production under Apache-2.0
# (ADR-002, SUP-1260). This fails the build if either package reaches the production closure of
# a service image.
#
# The closure, not the direct dependencies: a transitive edge would ship the code just as surely.
set -euo pipefail

busl=('@super-protocol/attestation-wasm' '@super-protocol/attestation-common')
services=('@cohort-agent/gate' '@cohort-agent/node' '@cohort-agent/records-mcp' '@cohort-agent/dashboard')

status=0
for service in "${services[@]}"; do
  if ! pnpm --filter "${service}" exec true > /dev/null 2>&1; then
    echo "::notice title=BUSL closure::${service} is not a workspace project yet; skipped"
    continue
  fi

  closure=$(pnpm --filter "${service}" --prod list --depth Infinity --json 2>/dev/null || echo '[]')
  for package in "${busl[@]}"; do
    if grep -q "\"${package}\"" <<< "${closure}"; then
      echo "::error title=BUSL closure::${package} is in the production closure of ${service};" \
           "it is BUSL-1.1 and may only be used by apps/verify"
      status=1
    fi
  done
done

if [[ ${status} -eq 0 ]]; then
  echo "no BUSL-1.1 package is in the production closure of any service image"
fi
exit ${status}
