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
  EXPECTED_INTERSECTION=1000 docker compose run --rm psi-client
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
| `bench/` | The measurement harnesses, one per candidate, plus the shared data generator. |
| `certs/` | Throwaway CA and leaf certs for the TLS channel. Spike material only. |
| `results/` | Raw JSONL output and build logs from the measured runs. |
| `FINDINGS.md` | The comparison, the numbers and the recommendation. |

## Reproducing the measurements

```bash
./certs/gen.sh
docker build -f apsi/Dockerfile -t psi-spike/apsi:2.0.0 apsi/
docker build -f pjc/Dockerfile  -t psi-spike/pjc:1727ca6 pjc/
docker compose build

REPS=5 ./bench/run-openmined.sh
REPS=3 ./bench/run-apsi.sh
REPS=3 ./bench/run-pjc.sh
node bench/summarize.mjs
```

Run them one at a time on an otherwise idle host; all three saturate every core.

## Identifiers

Both sides derive their sets from the same generator
(`openmined/src/ids.mjs`): `SHA-256("cohort-agent-spike-v1:" + n)`, hex-encoded,
so the expected intersection is known in advance and every run is checked
against it. All three candidates are measured over identical inputs.
