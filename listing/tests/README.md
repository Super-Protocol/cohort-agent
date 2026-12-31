# Listing tests

Two scripts: `run.sh` over the chart, `app.sh` over the two definitions.

## The chart

`run.sh` is what the marketplace catalog's `charts/tests/run.sh` would run on a
mirror PR, run in this repository first so a listing error cannot have its debut
in somebody else's repository (ADR-007 item 5). It does three things:

1. `helm lint` every case;
2. renders every case and diffs it against the golden of the same name;
3. asserts the invariants the listing depends on and a render can break
   silently — images pinned by digest, the two evidence exclusions, no route to
   the node's internal surface, one replica, and the one that matters most:
   **two organizations render byte-identical manifests** once the hostname is
   masked and the Secrets are dropped.

```bash
listing/tests/run.sh            # lint + render + diff + invariants
UPDATE=1 listing/tests/run.sh   # rewrite the goldens after an intended change
```

The goldens were taken with **Helm v3.19.0**, which is the version
`listing-check.yml` installs. A different minor can format a render differently;
if `run.sh` reports a diff that is only formatting, check your Helm version
before rewriting a golden.

The packs under `cases/` are **fixtures**: `trustSignature` and the policy files
say `FIXTURE` out loud, because nothing here verifies a signature — the chart
only has to carry those bytes to the right file. The pack that a node actually
accepts is built by `tools/make-pack.mjs` and signed by a privacy officer.

Since chart 0.2.0 the invariants also cover the identity component (ADR-010
item 1): the identity hostname appears only in the excluded ConfigMap and the
identity Ingress's excluded host; the realm document and the bootstrap script
are byte-identical across every golden case; Keycloak and PostgreSQL are pinned
by digest and keep the analyst chart's heap cap, probes and CVE mitigation; and a
render without an identity hostname, a seed or a first officer is refused.
`identity.py` checks that every credential the chart derives or is given is in a
Secret and nowhere else, and that every Secret reaches its container whole —
`envFrom` or a volume, never `secretKeyRef` or `items`.
`realm.py` reads the realm document out of the rendered bootstrap ConfigMap and
checks that the access token can carry only the audience, the username and the
roles `viewer`, `operator` and `officer` — never the officer's `realm-management`
roles, which a full-scope client would copy into every officer's token.

`documents.py` filters a multi-document render by `kind`. It parses no YAML on
purpose: this job installs Helm and nothing else, and splitting on the document
separator is all the text checks need.

## The definitions

`app.sh` is the other half of the same idea, and it **does not reimplement the
catalog's checks**. It stages `listing/` as the catalog expects to see it — the
two definitions as `apps/*/app.yaml`, the chart as `charts/cohort-agent` — and
runs `apps/tests/run.sh` from a pinned revision of
`Super-Protocol/swarm-marketplace-catalog` over that tree. A copy of those checks
living here would drift from theirs silently, which is exactly the class of
mistake they exist to catch.

```bash
listing/tests/app.sh                                        # pinned catalog, fetched
CATALOG_DIR=../swarm-marketplace-catalog listing/tests/app.sh   # against a checkout
BASE_REF=origin/main listing/tests/app.sh                   # version-bump baseline
```

That suite brings the specification schemas at the revision the catalog pins,
the marketplace's own `{{ … }}` grammar, the base-key check against this chart,
the placeholder-digest check, and the rule that a definition whose render changed
cannot keep a measured evidence digest. The version-bump check needs git history,
so `listing-check.yml` checks out with `fetch-depth: 0` and passes the pull
request's base as `BASE_REF`; the baseline is staged into the throwaway tree, so a
definition with no history yet passes on the truth rather than on a skip.

`definitions.py` is what only this repository can check: the chart version the
listing pins is the chart in this tree, the image allow-list is exactly what the
chart renders, `evidence.exclude` names exactly the pointers the chart annotates
with `swarm.io/exclude-evidence-fields`, the pack parameter is sensitive, and the
Lab C version differs from the honest one only in its version, its title, its
description and its image digests (ADR-007 item 7).

It renders under release name `cohort-agent`, because that is the release name
the marketplace gives a component when no prefix is configured — object names
come from it and `evidence.exclude` matches on object names, so a check rendered
under any other release name would compare the wrong strings.
