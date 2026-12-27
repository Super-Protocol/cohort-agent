#!/usr/bin/env bash
# Second measurement pass: the configurations the first pass could not run.
#  - OpenMined at 100k x 100k, which needs fpr=1e-6 (1e-9 overflows).
#  - private-join-and-compute at sizes under the 4 MiB gRPC message limit its
#    reference CLIs are built with.
set -uo pipefail
cd "$(dirname "$0")/.."

echo "[$(date -Is)] === openmined 100k @ fpr=1e-6 ==="
APPEND=1 SIZES=100000 PSI_FPR=1e-6 REPS_LARGE=3 ./bench/run-openmined.sh 2>&1 | tail -20

echo "[$(date -Is)] === pjc at smaller sizes ==="
OUT=results/pjc-small.jsonl REPS=2 PJC_SIZES="1000 5000" ./bench/run-pjc.sh 2>&1 | tail -20

echo "[$(date -Is)] === summary ==="
node bench/summarize.mjs
echo "[$(date -Is)] done"
