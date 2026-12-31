#!/usr/bin/env bash
#
# The chart tests the catalog would run, run here first (ADR-007 item 5): helm
# lint, a golden render per case, and the invariants the listing depends on and a
# render can break silently.
#
#   listing/tests/run.sh            # lint + render + diff + invariants
#   UPDATE=1 listing/tests/run.sh   # rewrite the goldens after an intended change
#
# Run from anywhere; paths resolve against the repository root.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"

chart=listing/chart
cases=listing/tests/cases
golden=listing/tests/golden
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# One release name and namespace for every case. Neither reaches an object name
# that a peer or the listing depends on; they are fixed so a golden says which
# listing it belongs to and a diff between two cases is a diff of the chart.
RELEASE=cohort
NAMESPACE=cohort-agent

# `limits.py` is the one check that needs a real YAML parser: it reads resource
# quantities out of the render rather than grepping for them, because a listing
# patch that lowers a request is the same outage and only the parsed render sees
# it. PyYAML is present on the GitHub runner image; the install is the fallback,
# pinned like everything else these workflows run.
python3 -c 'import yaml' 2>/dev/null ||
  pip install --quiet --disable-pip-version-check 'pyyaml==6.0.3'

update="${UPDATE:-}"
failures=0
note() { printf '\n\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  ok    %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }

# Which pack fixture a case renders with. The pack is a JSON document and goes in
# with `--set-file`, so the case files stay readable and the bytes the chart
# writes are the bytes of the fixture.
pack_for() {
  case "$1" in
    lab-a) printf '%s/pack-lab-a.json' "$cases" ;;
    *) printf '%s/pack-clinic.json' "$cases" ;;
  esac
}

render() {
  local name="$1"
  helm template "$RELEASE" "$chart" \
    --namespace "$NAMESPACE" \
    --values "$cases/$name.yaml" \
    --set-file "organizationPack=$(pack_for "$name")" \
    --include-crds --skip-tests
}

note "helm lint"
for name in clinic lab-a existing-pull-secret tls tag-render dashboard; do
  if helm lint "$chart" \
      --values "$cases/$name.yaml" \
      --set-file "organizationPack=$(pack_for "$name")" > "$out/lint-$name.txt" 2>&1; then
    pass "$name"
  else
    fail "$name"
    sed 's/^/        /' "$out/lint-$name.txt"
  fi
done

note "render against golden"
for name in clinic lab-a existing-pull-secret tls tag-render dashboard; do
  if ! render "$name" > "$out/$name.yaml" 2> "$out/$name.err"; then
    fail "$name (render)"
    sed 's/^/        /' "$out/$name.err"
    continue
  fi
  if [ -n "$update" ]; then
    cp "$out/$name.yaml" "$golden/$name.yaml"
    pass "$name (golden written)"
  elif diff -u "$golden/$name.yaml" "$out/$name.yaml" > "$out/$name.diff"; then
    pass "$name"
  else
    fail "$name"
    sed 's/^/        /' "$out/$name.diff"
  fi
done

# A render that failed leaves nothing to assert about, and every check below
# would then pass vacuously.
if [ "$failures" -ne 0 ]; then
  printf '\n%s check(s) failed\n' "$failures"
  exit 1
fi

note "a render has no hostname outside the two places the listing excludes"
# Everything organization-specific is in a Secret and the hostname is in a
# ConfigMap whose `/data` is excluded, so the only other place the hostname may
# appear is the Ingress rule (and its TLS host list, where TLS is on). Anywhere
# else is a field that varies between two deployments of one listing version and
# is not declared as varying.
for name in clinic lab-a tls dashboard; do
  host=$(awk '/^hostname:/ { print $2; exit }' "$cases/$name.yaml")
  # Drop every Secret document first: a Secret is lifted out of the manifests
  # before they are attested, so what is in one cannot move a digest.
  # The shapes that are allowed to carry it, matched whole: the three keys of the
  # public ConfigMap's `data` — all of it excluded, and all three per-organization
  # by nature — the Ingress rule's `host`, and an entry of the TLS host list.
  # Anything else that mentions the hostname is reported.
  config_keys="hostname|dashboardBoardOrder|dashboardPeerStatusUrls|identityHostname|oidcIssuer"
  allowed="^[0-9]+:[[:space:]]+((${config_keys}): |- host: |- )\"?[^\"]*${host//./\\.}[^\"]*\"?$"
  unexpected=$(python3 "$here/documents.py" --drop-kind Secret < "$out/$name.yaml" \
    | grep -n -F -- "$host" \
    | grep -v -E "$allowed" || true)
  if [ -z "$unexpected" ]; then
    pass "$name"
  else
    fail "$name: the hostname appears where nothing excludes it"
    printf '%s\n' "$unexpected" | sed 's/^/        /'
  fi
done

note "the identity hostname appears only where the listing excludes it"
# The same rule for the third hostname (ADR-010 item 1): the public ConfigMap —
# the hostname itself and the issuer URL built from it — and the identity
# Ingress's rule and TLS host. Keycloak's `KC_HOSTNAME` is in a Secret, dropped
# here like every Secret.
for name in clinic lab-a tls dashboard; do
  host=$(awk '/^identityHostname:/ { print $2; exit }' "$cases/$name.yaml")
  allowed="^[0-9]+:[[:space:]]+((identityHostname|oidcIssuer): |- host: |- )\"?[^\"]*${host//./\\.}[^\"]*\"?$"
  unexpected=$(python3 "$here/documents.py" --drop-kind Secret < "$out/$name.yaml" \
    | grep -n -F -- "$host" \
    | grep -v -E "$allowed" || true)
  if [ -z "$unexpected" ]; then
    pass "$name"
  else
    fail "$name: the identity hostname appears where nothing excludes it"
    printf '%s\n' "$unexpected" | sed 's/^/        /'
  fi
done

note "two organizations render the same manifests"
# The whole of ADR-007 item 6 in one check: with the hostname masked and the
# Secrets dropped, two deployments of this chart are byte-identical, so one
# listing version has one evidence digest per collecting-cloud API build.
clinic_masked="$out/clinic.masked"
lab_masked="$out/lab-a.masked"
python3 "$here/documents.py" --drop-kind Secret < "$out/clinic.yaml" \
  | sed 's/clinic\.conf-apps\.example\.test/HOSTNAME/g; s/clinic-id\.conf-apps\.example\.test/IDENTITY_HOSTNAME/g' > "$clinic_masked"
python3 "$here/documents.py" --drop-kind Secret < "$out/lab-a.yaml" \
  | sed 's/lab-a\.conf-apps\.example\.test/HOSTNAME/g; s/lab-a-id\.conf-apps\.example\.test/IDENTITY_HOSTNAME/g' > "$lab_masked"
if diff -u "$clinic_masked" "$lab_masked" > "$out/organizations.diff"; then
  pass "clinic and lab-a differ in the hostname and the Secrets alone"
else
  fail "clinic and lab-a render different manifests"
  sed 's/^/        /' "$out/organizations.diff"
fi

note "every container is admissible on a cluster space"
# A LimitRange the cloud writes refuses a container whose request is not its
# limit, or whose request is under 100m / 128Mi — at admission, so the Pod never
# exists and the hostname answers 503. See `limits.py`.
for name in clinic tag-render dashboard; do
  if output=$(python3 "$here/limits.py" < "$out/$name.yaml" 2>&1); then
    pass "$name: $output"
  else
    fail "$name"
    printf '%s\n' "$output" | sed 's/^/        /'
  fi
done

note "the identity component's credentials stay in Secrets, consumed whole"
# Every password the chart derives, the first officer's one-time password and
# the client secret: in a Secret and nowhere else, and every Secret reaches its
# container whole — `envFrom` or a volume, never `secretKeyRef` or `items`. See
# `identity.py`.
for name in clinic lab-a tls dashboard tag-render; do
  if output=$(python3 "$here/identity.py" < "$out/$name.yaml" 2>&1); then
    pass "$name: $output"
  else
    fail "$name"
    printf '%s\n' "$output" | sed 's/^/        /'
  fi
  seed=$(python3 -c 'import sys, yaml; print(yaml.safe_load(open(sys.argv[1]))["identity"]["secretSeed"])' "$cases/$name.yaml")
  if grep -qF -- "$seed" "$out/$name.yaml"; then
    fail "$name: the identity seed itself is in the render"
  fi
done

note "the access token carries the username and the three roles"
# The bearer token the node is handed carries no Keycloak admin roles and
# nothing personal beyond the username (see `realm.py`). Read from the rendered
# realm document: not full-scope, exactly viewer / operator / officer,
# no profile or e-mail scope, no mapper writing anything else into the access
# token. Without these the first officer's token carried their e-mail and
# nineteen realm-management roles. See `realm.py`.
if output=$(python3 "$here/realm.py" < "$out/clinic.yaml" 2>&1); then
  pass "$output"
else
  fail "the realm document lets more than the username and the roles into the access token"
  printf '%s\n' "$output" | sed 's/^/        /'
fi
# And the check catches the thing it exists for: the same render with the client
# made full-scope again is refused.
if sed 's/\\"fullScopeAllowed\\": false/\\"fullScopeAllowed\\": true/' "$out/clinic.yaml" \
    | python3 "$here/realm.py" > /dev/null 2>&1; then
  fail "realm.py accepted a full-scope cohort-console"
else
  pass "a full-scope cohort-console is refused"
fi

note "the realm and the bootstrap script are the same in every deployment"
# The analyst chart's 0.5.3 lesson (ADR-010 item 1): the realm document and the
# script the bootstrap Job runs are a ConfigMap attested in full, so they may not
# carry anything per-deployment. Byte-identical across every golden case, which
# differ in hostnames, officers, seeds, TLS and the board switch.
for name in clinic lab-a existing-pull-secret tls tag-render dashboard; do
  python3 -c '
import sys, yaml
for d in yaml.safe_load_all(open(sys.argv[1])):
    if d and d["kind"] == "ConfigMap" and d["metadata"]["name"].endswith("-identity-bootstrap"):
        sys.stdout.write(yaml.safe_dump(d["data"], sort_keys=True))
' "$out/$name.yaml" > "$out/$name.bootstrap"
done
for name in lab-a existing-pull-secret tls tag-render dashboard; do
  if [ -s "$out/clinic.bootstrap" ] && cmp -s "$out/clinic.bootstrap" "$out/$name.bootstrap"; then
    pass "$name: identical to clinic"
  else
    fail "$name: the bootstrap ConfigMap differs from clinic's (or is missing)"
  fi
done

note "invariants"
assert_contains() {
  if grep -qF -- "$2" "$1"; then pass "$3"; else fail "$3"; fi
}
assert_absent() {
  if grep -qF -- "$2" "$1"; then fail "$3"; else pass "$3"; fi
}

# Every image a deployment runs is pinned by digest. A moving tag leaves the
# manifests, and therefore the attested digest, unchanged while the software is
# replaced.
if [ "$(grep -c 'image: ghcr.io/super-protocol/cohort-agent/[a-z-]*@sha256:' "$out/clinic.yaml")" -eq 3 ]; then
  pass "all three images are pinned by digest"
else
  fail "all three images are pinned by digest"
fi
# Keycloak runs in three places (the server, its init container and the
# bootstrap Job) and PostgreSQL in one, all from the two digests the listing
# declares.
if [ "$(grep -c 'image: docker.io/bitnamilegacy/keycloak@sha256:' "$out/clinic.yaml")" -eq 3 ] &&
   [ "$(grep -c 'image: docker.io/bitnamilegacy/postgresql@sha256:' "$out/clinic.yaml")" -eq 1 ]; then
  pass "Keycloak and PostgreSQL are pinned by digest"
else
  fail "Keycloak and PostgreSQL are pinned by digest"
fi
assert_absent "$out/clinic.yaml" 'image: docker.io/bitnamilegacy/keycloak:' "no Keycloak tag reference where a digest was given"
assert_absent "$out/clinic.yaml" 'image: ghcr.io/super-protocol/cohort-agent/gate:' "no tag reference where a digest was given"

# The exclusions the listing mirrors in `evidence.exclude`.
assert_contains "$out/clinic.yaml" 'swarm.io/exclude-evidence-fields: "/data"' "the public ConfigMap excludes its data"
assert_contains "$out/clinic.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host"' "the Ingress excludes its host"
assert_contains "$out/tls.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host,/spec/tls/0/hosts/0"' "the TLS render excludes both hostname fields"
# The identity Ingress is its own object, so its pointer does not move with the
# board switch.
if [ "$(grep -c 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host"' "$out/dashboard.yaml")" -eq 1 ] &&
   grep -qF 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host,/spec/rules/1/host"' "$out/dashboard.yaml"; then
  pass "the identity Ingress excludes its own host, the node's Ingress its two"
else
  fail "the identity Ingress excludes its own host, the node's Ingress its two"
fi
# The node and the board read the issuer and the audience from the excluded
# ConfigMap (ADR-010 item 2), never as values in their spec.
assert_contains "$out/dashboard.yaml" 'key: oidcIssuer' "the issuer reaches the containers from the excluded ConfigMap"
assert_absent "$out/dashboard.yaml" 'value: "https://clinic-id.conf-apps.example.test' "the issuer is not a value in any Pod spec"
assert_contains "$out/dashboard.yaml" 'secretName: cohort-cohort-agent-oidc' "the board mounts the OIDC client Secret whole"

# Without an ingressClassName the Ingress is created, the cloud registers the
# hostname and writes its DNS, and nothing serves it.
assert_contains "$out/clinic.yaml" 'ingressClassName: nginx' "the Ingress names an ingress class"

# The node's localhost surface — the identity document the gate republishes, the
# exchange decision and `handshake/initiate` — must not be routable.
assert_absent "$out/clinic.yaml" '/internal' "no route to the node's internal surface"
assert_absent "$out/clinic.yaml" "containerPort: 8081" "the node publishes no container port"
assert_absent "$out/clinic.yaml" "containerPort: 8082" "records-mcp publishes no container port"

# One replica, because the node's identity keys are generated in the process and
# are non-extractable: a second replica would publish a second set of keys on one
# hostname.
assert_contains "$out/clinic.yaml" 'replicas: 1' "one replica"

# The demo dashboard (SUP-1249, ADR-009) is off unless a deployment asks for it,
# and asking for it is a different measured version: a fourth container and a
# second hostname are both in the Deployment spec.
assert_absent "$out/clinic.yaml" '- name: dashboard' "no dashboard container unless one is asked for"
assert_absent "$out/clinic.yaml" 'containerPort: 3000' "no board port unless one is asked for"
assert_contains "$out/dashboard.yaml" '- name: dashboard' "the dashboard renders when it is enabled"
assert_contains "$out/dashboard.yaml" 'containerPort: 3000' "the dashboard publishes its own port"
assert_contains "$out/dashboard.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host,/spec/rules/1/host"' \
  "the dashboard render excludes both Ingress hostnames"
# Which organizations the board reads is per-deployment and belongs in the
# excluded ConfigMap; in the Pod spec it would measure differently per
# organization (ADR-007 item 6).
assert_absent "$out/dashboard.yaml" 'value: "https://pharma.conf-apps.example.test/public/status"' \
  "the board's peers are not a value in the Pod spec"
assert_contains "$out/dashboard.yaml" 'key: dashboardPeerStatusUrls' "the board's peers come from the excluded ConfigMap"
# The dashboard is still only a reader: the node's surface stays on loopback.
assert_absent "$out/dashboard.yaml" '/internal' "no route to the node's internal surface, dashboard or not"

# The analyst chart's measured Keycloak decisions, carried over and held here
# (catalog `conversational-analyst-identity` 0.8.0): the CVE-2026-114938
# mitigation (SUP-896), the absolute heap cap (SUP-925), production mode
# against PostgreSQL rather than `start-dev`, and readiness that takes a minute
# of failures rather than three seconds to leave the Service (SUP-917).
assert_contains "$out/clinic.yaml" 'value: -XX:-UseBASE64Intrinsics' "Keycloak runs with the CVE-2026-114938 mitigation"
assert_contains "$out/clinic.yaml" 'JAVA_OPTS_KC_HEAP: "-Xms256m -Xmx768m"' "Keycloak's heap is capped at an absolute 768 MiB"
assert_contains "$out/clinic.yaml" 'name: KEYCLOAK_PRODUCTION' "Keycloak runs in production mode"
assert_contains "$out/clinic.yaml" 'path: /realms/master' "Keycloak's readiness reads the master realm"
assert_contains "$out/clinic.yaml" 'kind: PersistentVolumeClaim' "PostgreSQL keeps its data on a claim"

# The pull secret is a deploy-time credential, not part of the listing.
assert_contains "$out/clinic.yaml" 'type: kubernetes.io/dockerconfigjson' "a pull secret is rendered when one is given"
assert_absent "$out/existing-pull-secret.yaml" 'type: kubernetes.io/dockerconfigjson' "no pull secret is rendered when one already exists"
assert_contains "$out/existing-pull-secret.yaml" '- name: ghcr-pull' "an existing pull secret is referenced by name"

note "a pack without a policy set is refused"
if render_error=$(helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" \
      --values "$cases/clinic.yaml" \
      --set-file 'organizationPack=listing/tests/cases/pack-no-policies.json' 2>&1); then
  fail "a pack with no policies rendered anyway"
else
  if printf '%s' "$render_error" | grep -q 'carries no `policies`'; then
    pass "refused, naming what is missing"
  else
    fail "refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
fi

note "a dashboard without a hostname of its own is refused"
if render_error=$(helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" \
      --values "$cases/dashboard.yaml" --set dashboard.hostname= \
      --set-file 'organizationPack=listing/tests/cases/pack-clinic.json' 2>&1); then
  fail "a dashboard with no hostname rendered anyway"
else
  if printf '%s' "$render_error" | grep -q 'dashboard.hostname is required'; then
    pass "refused, naming what is missing"
  else
    fail "refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
fi

note "a render without an identity hostname is refused"
# Fixed on (ADR-010 item 1): a node told to trust an issuer on no hostname is a
# console nobody can sign in to, so the render fails rather than guess.
if render_error=$(helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" \
      --values "$cases/clinic.yaml" --set identityHostname= \
      --set-file 'organizationPack=listing/tests/cases/pack-clinic.json' 2>&1); then
  fail "a render with no identity hostname succeeded"
else
  if printf '%s' "$render_error" | grep -q 'identityHostname is required'; then
    pass "refused, naming what is missing"
  else
    fail "refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
fi

note "a render without the identity seed or the first officer is refused"
for unset in identity.secretSeed identity.firstOfficer.username identity.firstOfficer.password; do
  if render_error=$(helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" \
        --values "$cases/clinic.yaml" --set "$unset=" \
        --set-file 'organizationPack=listing/tests/cases/pack-clinic.json' 2>&1); then
    fail "a render with no $unset succeeded"
  elif printf '%s' "$render_error" | grep -q "$unset is required"; then
    pass "$unset: refused, naming what is missing"
  else
    fail "$unset: refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
done

note "a render without a hostname is refused"
if render_error=$(helm template "$RELEASE" "$chart" --namespace "$NAMESPACE" \
      --set-file 'organizationPack=listing/tests/cases/pack-clinic.json' 2>&1); then
  fail "a render with no hostname succeeded"
else
  if printf '%s' "$render_error" | grep -q 'hostname is required'; then
    pass "refused, naming what is missing"
  else
    fail "refused for the wrong reason"
    printf '%s\n' "$render_error" | sed 's/^/        /'
  fi
fi

printf '\n'
if [ "$failures" -ne 0 ]; then
  printf '%s check(s) failed\n' "$failures"
  exit 1
fi
printf 'all checks passed\n'
