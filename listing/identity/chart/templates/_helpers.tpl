{{/*
Object names are constants, not derived from the release: the namespace is the deployment's own,
and `evidence.exclude` matches on object names, so a name that moved with the release would be a
pointer the listing could not state.
*/}}
{{- define "cohort-identity.name" -}}cohort-identity{{- end -}}
{{- define "cohort-identity.databaseName" -}}cohort-identity-db{{- end -}}

{{- define "cohort-identity.selectorLabels" -}}
app.kubernetes.io/name: cohort-identity
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "cohort-identity.databaseSelectorLabels" -}}
app.kubernetes.io/name: cohort-identity-db
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "cohort-identity.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/part-of: cohort-agent
app.kubernetes.io/component: identity
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
The realm and the client: constants, because the realm document names them, the issuer URL ends in
the realm, and the node requires the client as the audience (ADR-010 §1).
*/}}
{{- define "cohort-identity.realm" -}}cohort{{- end -}}
{{- define "cohort-identity.clientId" -}}cohort-console{{- end -}}

{{- define "cohort-identity.issuer" -}}
{{- printf "https://%s/realms/%s" (required "hostname is required: the issuer every token names is on it" .Values.hostname) (include "cohort-identity.realm" .) -}}
{{- end -}}

{{- define "cohort-identity.image" -}}
{{- $image := .image -}}
{{- if $image.digest -}}
{{- printf "%s@%s" $image.repository $image.digest -}}
{{- else if $image.tag -}}
{{- printf "%s:%s" $image.repository $image.tag -}}
{{- else -}}
{{- fail (printf "images.%s needs a digest or a tag" .key) -}}
{{- end -}}
{{- end -}}

{{/*
A credential derived from `secretSeed`: SHA-256 over the seed and a label, hex. Only ever rendered
into a Secret.
*/}}
{{- define "cohort-identity.credential" -}}
{{- $seed := required "secretSeed is required: the internal credentials are derived from it (the listing generates it)" .context.Values.secretSeed -}}
{{- if lt (len $seed) 16 -}}
{{- fail "secretSeed must be at least 16 characters: every internal credential is derived from it" -}}
{{- end -}}
{{- printf "cohort-identity/%s/%s" .label $seed | sha256sum -}}
{{- end -}}

{{/*
The bitnami images run as 1001 and keep their writable state on emptyDirs and the database
volume, so the root filesystem stays read-only.
*/}}
{{- define "cohort-identity.securityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
runAsNonRoot: true
runAsUser: 1001
capabilities:
  drop:
    - ALL
{{- end -}}
