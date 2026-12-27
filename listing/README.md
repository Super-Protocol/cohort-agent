# Marketplace listing

`app.yaml` (a `swarm.cloud/v1alpha1 AppDefinition`) and the `cohort-agent` Helm
chart under `chart/`, plus `versions/labc/` — the Lab C listing version that is
seeded to the recording stand's private marketplace and is **never** merged to
the public catalog (ADR-007 items 5 and 7).

Authored in SUP-1251. `evidence.expectedDigest` is read from two real
deployments, never from a local render.
