# PSI library spike (SUP-1239)

Stage 1 spike for [Cohort Agent](../../README.md): which Private Set Intersection
library does the application ship?

Everything here is runnable. Each candidate is built into a Docker image from a
base image **pinned by digest**, and every number in
[`FINDINGS.md`](FINDINGS.md) was measured on the agent host with the scripts in
`bench/`, not quoted from a paper.

## The minimal runnable example

Two containers, two organizations, one mutually authenticated TLS 1.3 channel,
an intersection over SHA-256-hashed identifiers:

```bash
./certs/gen.sh
docker compose build
SERVER_SET_SIZE=10000 CLIENT_SET_SIZE=10000 CLIENT_SET_OFFSET=9000 \
  EXPECTED_INTERSECTION=1000 PSI_DATA_STRUCTURE=Raw \
  docker compose run --rm psi-client
```

It prints one JSON line:

```json
{"label":"run","reveal":true,"client_set":10000,"intersection_size":1000,
 "expected_intersection":1000,"correct":true, ...}
```

`psi-server` holds identifiers `0..9999`, `psi-client` holds `9000..18999`, and
the client learns the 1000 they share — and learns nothing else about the
server's set, while the server learns nothing about the client's.

Set `PSI_REVEAL=false` for the cardinality-only variant, which is what the
Cohort Agent egress gateway actually needs: a count to threshold, not a list.

## Layout

| Path | What it is |
|---|---|
| `openmined/` | The recommended implementation: a Node service around `@openmined/psi.js`, plus its Dockerfile. |
| `apsi/` | Dockerfile that builds Microsoft APSI v2.0.0 from source via vcpkg. |
| `pjc/` | Dockerfile that builds Google private-join-and-compute via Bazel. |
| `bench/` | The measurement harnesses, one per candidate, the shared data generator, the defect probe, and `assemble-findings.sh`, which rebuilds `FINDINGS.md` so no number in it is typed by hand. |
| `certs/` | Throwaway CA and leaf certs for the TLS channel. Spike material only. |
| `results/` | Raw JSONL output and build logs from the measured runs. |
| `FINDINGS.md` | The comparison, the numbers and the recommendation. |

## Reproducing the measurements

```bash
./certs/gen.sh
docker build -f apsi/Dockerfile -t psi-spike/apsi:2.0.0 apsi/
docker build -f pjc/Dockerfile  -t psi-spike/pjc:1727ca6 pjc/
docker compose build

./bench/run-all.sh      # all three candidates at 10k and 100k
./bench/run-round2.sh   # 100k at fpr=1e-6, and PJC below its 4 MiB wall
./bench/run-round3.sh   # the recommended Raw configuration
./bench/assemble-findings.sh
```

Run them one at a time on an otherwise idle host; all three saturate every core,
and a contended host moves the numbers. Every result row carries the host's
1-minute load average, so a reader can see the conditions it was taken under.

`bench/probe-openmined-limit.mjs` reproduces the two `@openmined/psi.js`
defects, one case per process:

```bash
docker run --rm \
  -e PROBE_CASES='[{"server":1000,"client":96039,"ds":"GCS"}]' \
  -v "$PWD/bench/probe-openmined-limit.mjs:/app/probe.mjs:ro" \
  psi-spike/openmined:2.0.6 node /app/probe.mjs
```

## Identifiers

Both sides derive their sets from the same generator
(`openmined/src/ids.mjs`): `SHA-256("cohort-agent-spike-v1:" + n)`, hex-encoded,
so the expected intersection is known in advance and every run is checked
against it. All three candidates are measured over identical inputs.
