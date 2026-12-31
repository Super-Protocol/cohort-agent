{{/*
Names. One Pod, one Service, one Ingress, two Secrets and a ConfigMap, all named
from the release so a render says which deployment it belongs to and nothing
more.
*/}}
{{- define "cohort-agent.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "cohort-agent.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "cohort-agent.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "cohort-agent.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "cohort-agent.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "cohort-agent.selectorLabels" -}}
app.kubernetes.io/name: {{ include "cohort-agent.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
The pack, parsed once. Only ever used to read `policies` out of it: `pack.json`
itself is written from the original string, because the officer's signature
covers the trust section and nothing here is allowed to be the reason a byte of
it moved.
*/}}
{{- define "cohort-agent.pack" -}}
{{- fromJson (required "organizationPack is required: a node does not start without the signed pack" .Values.organizationPack) | toJson -}}
{{- end -}}

{{/*
An image reference. A digest wins over a tag, because a digest is what the
listing declares and what the cloud resolves (ADR-007 item 4); a render with
neither is a mistake worth failing on rather than a `:latest` nobody declared.
*/}}
{{- define "cohort-agent.image" -}}
{{- $image := .image -}}
{{- if $image.digest -}}
{{- printf "%s@%s" $image.repository $image.digest -}}
{{- else if $image.tag -}}
{{- printf "%s:%s" $image.repository $image.tag -}}
{{- else -}}
{{- fail (printf "images.%s needs a digest or a tag" .key) -}}
{{- end -}}
{{- end -}}

{{- define "cohort-agent.packSecretName" -}}
{{- printf "%s-pack" (include "cohort-agent.fullname" .) -}}
{{- end -}}

{{- define "cohort-agent.policySecretName" -}}
{{- printf "%s-policies" (include "cohort-agent.fullname" .) -}}
{{- end -}}

{{- define "cohort-agent.publicConfigName" -}}
{{- printf "%s-public" (include "cohort-agent.fullname" .) -}}
{{- end -}}

{{- define "cohort-agent.pullSecretName" -}}
{{- if .Values.imagePullSecret.name -}}
{{- .Values.imagePullSecret.name -}}
{{- else -}}
{{- printf "%s-pull" (include "cohort-agent.fullname" .) -}}
{{- end -}}
{{- end -}}

{{/*
The same security context for all three containers. Nothing here writes to its
own filesystem: the receipts go to an emptyDir and everything else is read-only
by design.
*/}}
{{- define "cohort-agent.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop:
    - ALL
{{- end -}}

{{/*
The identity component (ADR-010 item 1). Its objects are named from the same
release, with an `-identity` suffix, and its Pods carry `app.kubernetes.io/name`
values of their own — `cohort-identity` and `cohort-identity-db` — so that the
node's Deployment and Service, which select on `cohort-agent.selectorLabels`,
can never pick a Keycloak or PostgreSQL Pod up as one of theirs.
*/}}
{{- define "cohort-agent.identityName" -}}
{{- printf "%s-identity" (include "cohort-agent.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "cohort-agent.identityDatabaseName" -}}
{{- printf "%s-identity-db" (include "cohort-agent.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "cohort-agent.identitySelectorLabels" -}}
app.kubernetes.io/name: cohort-identity
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "cohort-agent.identityDatabaseSelectorLabels" -}}
app.kubernetes.io/name: cohort-identity-db
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "cohort-agent.identityLabels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/part-of: {{ include "cohort-agent.name" . }}
app.kubernetes.io/component: identity
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
The realm every token is issued in. A constant: the realm JSON names it, the
issuer URL ends in it, and a per-deployment realm name would be a per-deployment
ConfigMap.
*/}}
{{- define "cohort-agent.realm" -}}cohort{{- end -}}

{{/*
The OIDC client the dashboard signs people in with, and therefore the audience
the node requires in every access token it accepts. A constant for the same
reason as the realm.
*/}}
{{- define "cohort-agent.oidcClientId" -}}cohort-console{{- end -}}

{{/*
The public issuer URL, which is what `iss` says in every token: Keycloak's
`KC_HOSTNAME` is the identity hostname with no path, so the realm lives under
`/realms/<realm>` on it.
*/}}
{{- define "cohort-agent.oidcIssuer" -}}
{{- printf "https://%s/realms/%s" (required "identityHostname is required: every deployment ships its identity provider, and the issuer URL every token names is on that hostname" .Values.identityHostname) (include "cohort-agent.realm" .) -}}
{{- end -}}

{{/*
Where the JWKS is fetched from inside the namespace: Keycloak's Service, plain
HTTP, no hostname. The keys are the same keys the public issuer serves; the node
checks `iss` against the public URL above and the signature against these.
*/}}
{{- define "cohort-agent.oidcJwksUrl" -}}
{{- printf "http://%s:%v/realms/%s/protocol/openid-connect/certs" (include "cohort-agent.identityName" .) .Values.ports.identity (include "cohort-agent.realm" .) -}}
{{- end -}}

{{/*
A credential derived from `identity.secretSeed`: SHA-256 over the seed and a
label, hex. Only ever rendered into a Secret. See `values.yaml` for why these are
derived rather than drawn at random.
*/}}
{{- define "cohort-agent.identityCredential" -}}
{{- $seed := required "identity.secretSeed is required: the identity component's passwords are derived from it (the listing generates it)" .context.Values.identity.secretSeed -}}
{{- if lt (len $seed) 16 -}}
{{- fail "identity.secretSeed must be at least 16 characters: every identity credential is derived from it" -}}
{{- end -}}
{{- printf "cohort-identity/%s/%s" .label $seed | sha256sum -}}
{{- end -}}

{{/*
The security context of the identity component's containers. The bitnami images
run as 1001 and keep their writable state on emptyDirs and the database volume,
so the root filesystem stays read-only here as it does for the node.
*/}}
{{- define "cohort-agent.identitySecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
runAsNonRoot: true
runAsUser: 1001
capabilities:
  drop:
    - ALL
{{- end -}}
