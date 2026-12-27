# Marketplace listing

`app.yaml` (a `swarm.cloud/v1alpha1 AppDefinition`) and the `cohort-agent` Helm
chart under `chart/`, plus `versions/labc/` — the Lab C listing version that is
seeded to the recording stand's private marketplace and is **never** merged to
the public catalog (ADR-007 items 5 and 7).

The **chart** landed first, in SUP-1269, because the first real node pair had to
be deployed on the development cloud before the recording clouds existed; see
`chart/README.md` for what a deployment supplies and `tests/README.md` for the
checks that keep one listing version to one evidence digest.

The **listing** is authored in SUP-1251. `evidence.expectedDigest` is read from
two real deployments, never from a local render.
