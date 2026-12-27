#!/usr/bin/env bash
# Third pass: the recommended configuration — DataStructure::Raw, which has no
# false positives and no dependence on `fpr`, the parameter behind both of the
# GCS defects.
set -uo pipefail
cd "$(dirname "$0")/.."
echo "[$(date -Is)] === openmined, Raw container ==="
APPEND=1 DS=Raw PSI_FPR=1e-9 SIZES="10000 100000" REPS_SMALL=3 REPS_LARGE=2 \
  ./bench/run-openmined.sh 2>&1 | tail -30
echo "[$(date -Is)] === summary ==="
node bench/summarize.mjs
echo "[$(date -Is)] done"
