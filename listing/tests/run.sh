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
    # The Clinic's pack with a `guardrails` section beside its `policies`: the
    # rails configuration the Secret carries and the node hashes (ADR-010 §8.2).
    guardrails) printf '%s/pack-guardrails.json' "$cases" ;;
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
for name in clinic lab-a existing-pull-secret tls tag-render dashboard guardrails; do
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
for name in clinic lab-a existing-pull-secret tls tag-render dashboard guardrails; do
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
  config_keys="hostname|dashboardBoardOrder|dashboardPeerStatusUrls"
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

note "two organizations render the same manifests"
# The whole of ADR-007 item 6 in one check: with the hostname masked and the
# Secrets dropped, two deployments of this chart are byte-identical, so one
# listing version has one evidence digest per collecting-cloud API build.
clinic_masked="$out/clinic.masked"
lab_masked="$out/lab-a.masked"
python3 "$here/documents.py" --drop-kind Secret < "$out/clinic.yaml" \
  | sed 's/clinic\.conf-apps\.example\.test/HOSTNAME/g' > "$clinic_masked"
python3 "$here/documents.py" --drop-kind Secret < "$out/lab-a.yaml" \
  | sed 's/lab-a\.conf-apps\.example\.test/HOSTNAME/g' > "$lab_masked"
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
for name in clinic tag-render dashboard guardrails; do
  if output=$(python3 "$here/limits.py" < "$out/$name.yaml" 2>&1); then
    pass "$name: $output"
  else
    fail "$name"
    printf '%s\n' "$output" | sed 's/^/        /'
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
assert_absent "$out/clinic.yaml" 'image: ghcr.io/super-protocol/cohort-agent/gate:' "no tag reference where a digest was given"

# The exclusions the listing mirrors in `evidence.exclude`.
assert_contains "$out/clinic.yaml" 'swarm.io/exclude-evidence-fields: "/data"' "the public ConfigMap excludes its data"
assert_contains "$out/clinic.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host"' "the Ingress excludes its host"
assert_contains "$out/tls.yaml" 'swarm.io/exclude-evidence-fields: "/spec/rules/0/host,/spec/tls/0/hosts/0"' "the TLS render excludes both hostname fields"

# Without an ingressClassName the Ingress is created, the cloud registers the
# hostname and writes its DNS, and nothing serves it.
assert_contains "$out/clinic.yaml" 'ingressClassName: nginx' "the Ingress names an ingress class"

# The console's archive import is one JSON body of every generation this
# organization has applied, and the controller's own defaults — 1 MB of body and
# 60 s of answer — are both below it (SUP-1446). Without these three annotations
# the ingress refuses the archive of any deployment that has been operated long
# enough to be worth restoring, in front of the node, where nothing the node says
# reaches the screen. The body ceiling is asserted against the node's own
# `JSON_BODY_LIMIT`: the two have to refuse the same archive.
assert_contains "$out/clinic.yaml" 'nginx.ingress.kubernetes.io/proxy-body-size: "16m"' \
  "the ingress accepts a body the node accepts"
assert_contains "$out/clinic.yaml" 'nginx.ingress.kubernetes.io/proxy-read-timeout: "180"' \
  "the ingress waits longer than the node's import ceiling"
assert_contains "$out/clinic.yaml" 'nginx.ingress.kubernetes.io/proxy-send-timeout: "180"' \
  "the ingress sends for longer than the node's import ceiling"

# The node's localhost surface — the identity document the gate republishes, the
# exchange decision and `handshake/initiate` — must not be routable.
assert_absent "$out/clinic.yaml" '/internal' "no route to the node's internal surface"
assert_absent "$out/clinic.yaml" "containerPort: 8081" "the node publishes no container port"
assert_absent "$out/clinic.yaml" "containerPort: 8082" "records-mcp publishes no container port"

# One replica, because the node's identity keys are generated in the process and
# are non-extractable: a second replica would publish a second set of keys on one
# hostname.
assert_contains "$out/clinic.yaml" 'replicas: 1' "one replica"

# The rails sidecar (ADR-010 §8, SUP-1394), off for the same reason and with the
# same consequence: a fourth container in the Deployment spec is a different
# measured version, which is why `0.1.8` renders three and the `0.2.0` listing
# SUP-1384 measures renders four.
assert_absent "$out/clinic.yaml" '- name: guardrails' "no rails sidecar unless one is asked for"
assert_absent "$out/clinic.yaml" 'COHORT_GUARDRAILS_DIR' "the node is told about no rails it has no sidecar for"
assert_contains "$out/guardrails.yaml" '- name: guardrails' "the rails sidecar renders when it is enabled"
assert_contains "$out/guardrails.yaml" 'value: http://127.0.0.1:8081/internal/model/complete' \
  "the sidecar's only address is the node's loopback relay"
assert_contains "$out/guardrails.yaml" 'value: /etc/cohort/guardrails' "the node is told where the rails were mounted"
# The rails are a configuration the officer signed, carried in the pack: the
# patterns themselves must never be in the Pod spec, where they would measure
# differently per organization (ADR-007 item 6).
python3 "$here/documents.py" --drop-kind Secret < "$out/guardrails.yaml" > "$out/guardrails.nosecrets"
assert_absent "$out/guardrails.nosecrets" 'regex_detection' "the rails patterns are in the Secret and not in the Pod spec"
# Like the node's, the sidecar's surface is loopback with no container port, so
# nothing in the cluster can route to the process that holds the prompts.
assert_absent "$out/guardrails.yaml" 'containerPort: 8083' "the sidecar publishes no container port"
# NeMo Guardrails reports usage to NVIDIA unless opted out. A container inside a
# confidential perimeter reports nothing anywhere, and a reader of the Pod spec
# should be able to see that without reading the Dockerfile.
assert_contains "$out/guardrails.yaml" 'NEMO_GUARDRAILS_NO_USAGE_STATS' "the sidecar's usage reporting is off in the Pod spec"
assert_contains "$out/guardrails.yaml" 'DO_NOT_TRACK' "the sidecar honours DO_NOT_TRACK in the Pod spec"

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
# The dashboard's surface stays off the network either way: the node's loopback
# routes are not in any Ingress, dashboard or not.
assert_absent "$out/dashboard.yaml" '/internal' "no route to the node's internal surface, dashboard or not"

# The OIDC half (ADR-010 §1.1, SUP-1379). The dashboard is the confidential
# client, so it needs two things a read-only board did not: the origin a browser
# reaches it on, for the redirect URI, and the pack the client secret travels in.
assert_contains "$out/dashboard.yaml" 'key: dashboardPublicUrl' "the console's own origin comes from the excluded ConfigMap"
assert_contains "$out/dashboard.yaml" 'dashboardPublicUrl: "https://clinic-board.conf-apps.example.test"' \
  "the origin is the board hostname over https"
if [ "$(grep -c 'mountPath: /etc/cohort/pack' "$out/dashboard.yaml")" -eq 4 ]; then
  pass "the pack is mounted into all four containers, the dashboard included"
else
  fail "the pack is mounted into all four containers, the dashboard included"
fi
# The listing gains no identity-provider parameter: the issuer, the client and the
# role claim are signed state inside the pack, and the form stays two hostnames
# and one document (ADR-010 §1.3).
for parameter in issuer clientId roleClaim identityProvider oidcClientSecret; do
  assert_absent "$out/dashboard.yaml" "$parameter" "the render names no \`$parameter\` of its own"
done

# The applied state's claim (ADR-010 §3.1). One object per deployment, the same
# object in both renders, and the receipts on it: a change receipt that did not
# survive the restart after it would be a receipt of nothing.
assert_contains "$out/clinic.yaml" 'kind: PersistentVolumeClaim' "the state claim is rendered"
assert_contains "$out/clinic.yaml" 'name: cohort-cohort-agent-state' "the claim is named from the release"
assert_contains "$out/clinic.yaml" 'claimName: cohort-cohort-agent-state' "the Pod mounts the claim"
assert_contains "$out/clinic.yaml" 'value: "/var/lib/cohort/state/receipts"' "the receipt store moved onto the claim"
assert_contains "$out/clinic.yaml" 'value: "/var/lib/cohort/state"' "the node is told where its applied state is"
assert_absent "$out/clinic.yaml" 'name: receipts' "the receipts are no longer an emptyDir of their own"
# The claim is the same object in both golden renders, which is what keeps it out
# of the per-organization difference: the claim, its name and its mount are in the
# spec and so in the digest; what is written inside it is not. The
# "two organizations render the same manifests" check above covers the Pod spec;
# this one covers the claim itself, which is a document of its own.
if diff <(python3 "$here/documents.py" --keep-kind PersistentVolumeClaim < "$out/clinic.yaml") \
        <(python3 "$here/documents.py" --keep-kind PersistentVolumeClaim < "$out/lab-a.yaml") > "$out/claim.diff"; then
  pass "the state claim is the same object in both golden renders"
else
  fail "the state claim is the same object in both golden renders"
  sed 's/^/        /' "$out/claim.diff"
fi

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
