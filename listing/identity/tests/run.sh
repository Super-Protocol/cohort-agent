#!/usr/bin/env bash
#
# The identity provider's chart tests, run here before the catalog mirror runs its own: helm lint,
# a golden render per case, and the invariants the listing depends on and a render can break
# silently.
#
#   listing/identity/tests/run.sh            # lint + render + diff + invariants
#   UPDATE=1 listing/identity/tests/run.sh   # rewrite the goldens after an intended change
#
# Run from anywhere; paths resolve against the repository root.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cd "$root"

chart=listing/identity/chart
cases=listing/identity/tests/cases
golden=listing/identity/tests/golden
documents=listing/tests/documents.py
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# The release name the marketplace gives this component: `<app name>-<component name>`. No object
# name is derived from it — they are constants (`_helpers.tpl`) — so it reaches only labels.
RELEASE=cohort-identity-identity
NAMESPACE=cohort-identity
CASES=(clinic lab-a tls)

python3 -c 'import yaml' 2>/dev/null ||
  pip install --quiet --disable-pip-version-check 'pyyaml==6.0.3'

update="${UPDATE:-}"
failures=0
note() { printf '\n\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  ok    %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }

render() {
  helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" --values "$cases/$1.yaml" "${@:2}"
}

note "helm lint"
for name in "${CASES[@]}"; do
  if helm lint "$chart" --values "$cases/$name.yaml" > "$out/lint-$name.txt" 2>&1; then
    pass "$name"
  else
    fail "$name"
    sed 's/^/        /' "$out/lint-$name.txt"
  fi
done

note "render against golden"
for name in "${CASES[@]}"; do
  if ! render "$name" > "$out/$name.yaml" 2> "$out/$name.err"; then
    fail "$name (render)"
    sed 's/^/        /' "$out/$name.err"
    continue
  fi
  if [ -n "$update" ]; then
    cp "$out/$name.yaml" "$golden/$name.yaml"
    pass "$name (golden updated)"
  elif diff -u "$golden/$name.yaml" "$out/$name.yaml" > "$out/$name.diff"; then
    pass "$name"
  else
    fail "$name differs from its golden"
    sed 's/^/        /' "$out/$name.diff" | head -60
  fi
done

note "the identity hostname appears only where the listing excludes it"
# The Ingress rule's host and, with TLS on, its TLS host. Keycloak's `KC_HOSTNAME` and the board
# URL are in Secrets, dropped here like every Secret.
for name in "${CASES[@]}"; do
  host=$(awk '/^hostname:/ { print $2; exit }' "$cases/$name.yaml")
  unexpected=$(python3 "$documents" --drop-kind Secret < "$out/$name.yaml" \
    | grep -n -F -- "$host" \
    | grep -v -E "^[0-9]+:[[:space:]]+(- host: |- )\"?${host//./\\.}\"?$" || true)
  if [ -z "$unexpected" ]; then
    pass "$name"
  else
    fail "$name: the identity hostname appears where nothing excludes it"
    printf '%s\n' "$unexpected" | sed 's/^/        /'
  fi
done

note "the board hostname and the first officer are in Secrets only"
for name in "${CASES[@]}"; do
  board=$(awk '/^boardHostname:/ { print $2; exit }' "$cases/$name.yaml")
  officer=$(awk '/^  username:/ { print $2; exit }' "$cases/$name.yaml" | tr '[:upper:]' '[:lower:]')
  if python3 "$documents" --drop-kind Secret < "$out/$name.yaml" | grep -q -i -F -e "$board" -e "$officer"; then
    fail "$name: the board hostname or the officer's name is outside a Secret"
  else
    pass "$name"
  fi
done

note "two organizations render the same manifests"
# With the identity hostname masked and the Secrets dropped, two deployments — one with test
# users, one without — are byte-identical, so one listing version is one evidence digest.
python3 "$documents" --drop-kind Secret < "$out/clinic.yaml" \
  | sed 's/clinic-id\.conf-apps\.example\.test/IDENTITY_HOSTNAME/g' > "$out/clinic.masked"
python3 "$documents" --drop-kind Secret < "$out/lab-a.yaml" \
  | sed 's/lab-a-id\.conf-apps\.example\.test/IDENTITY_HOSTNAME/g' > "$out/lab-a.masked"
if diff -u "$out/clinic.masked" "$out/lab-a.masked" > "$out/organizations.diff"; then
  pass "clinic and lab-a differ in the identity hostname and the Secrets alone"
else
  fail "clinic and lab-a differ outside the identity hostname and the Secrets"
  sed 's/^/        /' "$out/organizations.diff" | head -40
fi

note "the credentials stay in Secrets, consumed whole"
for name in "${CASES[@]}"; do
  if output=$(python3 "$here/identity.py" < "$out/$name.yaml" 2>&1); then
    pass "$name: $output"
  else
    fail "$name"
    printf '%s\n' "$output" | sed 's/^/        /'
  fi
  seed=$(python3 -c 'import sys, yaml; print(yaml.safe_load(open(sys.argv[1]))["secretSeed"])' "$cases/$name.yaml")
  if grep -qF -- "$seed" "$out/$name.yaml"; then
    fail "$name: the seed itself is in the render"
  fi
done

note "the access token carries the username and the three roles"
if output=$(python3 "$here/realm.py" < "$out/clinic.yaml" 2>&1); then
  pass "$output"
else
  fail "the realm document lets more than the username and the roles into the access token"
  printf '%s\n' "$output" | sed 's/^/        /'
fi
if sed 's/\\"fullScopeAllowed\\": false/\\"fullScopeAllowed\\": true/' "$out/clinic.yaml" \
    | python3 "$here/realm.py" > /dev/null 2>&1; then
  fail "realm.py accepted a full-scope cohort-console"
else
  pass "a full-scope cohort-console is refused"
fi

note "the realm and the bootstrap script are the same in every deployment"
for name in "${CASES[@]}"; do
  python3 -c '
import sys, yaml
for d in yaml.safe_load_all(open(sys.argv[1])):
    if d and d["kind"] == "ConfigMap" and d["metadata"]["name"] == "cohort-identity-bootstrap":
        sys.stdout.write(yaml.safe_dump(d["data"], sort_keys=True))
' "$out/$name.yaml" > "$out/$name.bootstrap"
done
for name in lab-a tls; do
  if [ -s "$out/clinic.bootstrap" ] && cmp -s "$out/clinic.bootstrap" "$out/$name.bootstrap"; then
    pass "$name: identical to clinic"
  else
    fail "$name: the bootstrap ConfigMap differs from clinic's (or is missing)"
  fi
done
if bash -n "$chart/files/identity-bootstrap.sh"; then pass "the bootstrap script parses"; else fail "the bootstrap script does not parse"; fi

note "invariants"
assert_contains() { if grep -qF -- "$2" "$1"; then pass "$3"; else fail "$3"; fi; }
assert_absent() { if grep -qF -- "$2" "$1"; then fail "$3"; else pass "$3"; fi; }
# Keycloak runs in three places (the server, its init container and the bootstrap Job) and
# PostgreSQL in one, all from the two digests the listing declares.
if [ "$(grep -c 'image: docker.io/bitnamilegacy/keycloak@sha256:' "$out/clinic.yaml")" -eq 3 ] &&
   [ "$(grep -c 'image: docker.io/bitnamilegacy/postgresql@sha256:' "$out/clinic.yaml")" -eq 1 ]; then
  pass "Keycloak and PostgreSQL are pinned by digest"
else
  fail "Keycloak and PostgreSQL are pinned by digest"
fi
assert_absent "$out/clinic.yaml" 'image: docker.io/bitnamilegacy/keycloak:' "no tag reference where a digest was given"
assert_contains "$out/clinic.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host"' "the Ingress excludes its host"
assert_contains "$out/tls.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host,/spec/tls/0/hosts/0"' "the TLS render excludes both hostname fields"
assert_contains "$out/clinic.yaml" 'ingressClassName: nginx' "the Ingress names its class"
assert_absent "$out/clinic.yaml" 'checksum/' "no checksum annotation that would hash a namespace or a password"
# The analyst chart's measured Keycloak decisions (catalog `conversational-analyst-identity`
# 0.8.0) and ADR-010 §6's: production mode, the CVE-2026-114938 mitigation, the absolute heap
# cap, patient readiness, data on a claim.
assert_contains "$out/clinic.yaml" 'value: -XX:-UseBASE64Intrinsics' "Keycloak runs with the CVE-2026-114938 mitigation"
assert_contains "$out/clinic.yaml" 'JAVA_OPTS_KC_HEAP: "-Xms256m -Xmx768m"' "Keycloak's heap is capped at an absolute 768 MiB"
assert_contains "$out/clinic.yaml" 'name: KEYCLOAK_PRODUCTION' "Keycloak runs in production mode"
assert_contains "$out/clinic.yaml" 'path: /realms/master' "Keycloak's readiness reads the master realm"
assert_contains "$out/clinic.yaml" 'kind: PersistentVolumeClaim' "PostgreSQL keeps its data on a claim"
assert_contains "$out/clinic.yaml" '\"accessTokenLifespan\": 300' "access tokens live at most five minutes"
assert_contains "$out/clinic.yaml" '\"pkce.code.challenge.method\": \"S256\"' "the client requires PKCE S256"
# Test users reach the bootstrap Secret and nothing else.
assert_contains "$out/lab-a.yaml" 'officer|lab-a-test-officer-pw' "lab-a's test users are in its bootstrap Secret"
assert_contains "$out/clinic.yaml" 'TEST_USERS: ""' "clinic has none"

note "every container clears a cluster space's LimitRange"
# A 100m / 128Mi floor and a request/limit ratio of 1, which the cloud writes into every space.
if output=$(python3 - "$out/clinic.yaml" <<'EOF'
import sys, yaml
problems = []
for d in yaml.safe_load_all(open(sys.argv[1])):
    if not d:
        continue
    spec = (d.get("spec") or {}).get("template", {}).get("spec")
    if not spec:
        continue
    for c in [*(spec.get("initContainers") or []), *(spec.get("containers") or [])]:
        r = c.get("resources") or {}
        if r.get("requests") != r.get("limits") or not r.get("limits"):
            problems.append(f"{d['kind']}/{d['metadata']['name']}:{c['name']} requests != limits")
print("\n".join(problems) or "every container's requests equal its limits")
sys.exit(1 if problems else 0)
EOF
); then pass "$output"; else fail "LimitRange"; printf '%s\n' "$output" | sed 's/^/        /'; fi

note "a render without a required value is refused, naming it"
for unset in hostname boardHostname secretSeed clientSecret firstOfficer.username firstOfficer.email firstOfficer.password; do
  if render_error=$(render clinic --set "$unset=" 2>&1); then
    fail "a render with no $unset succeeded"
  elif printf '%s' "$render_error" | grep -q "$unset is required"; then
    pass "$unset"
  else
    fail "$unset: refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
done
if render clinic --set secretSeed=short > /dev/null 2>&1; then
  fail "a seed under 16 characters was accepted"
else
  pass "a seed under 16 characters is refused"
fi

note "result"
if [ "$failures" -eq 0 ]; then
  pass "everything passed"
else
  fail "$failures check(s) failed"
  exit 1
fi
