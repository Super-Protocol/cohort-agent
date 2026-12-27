#!/usr/bin/env bash
# OpenMined PSI benchmark: both sides in their own container, mutually
# authenticated TLS between them, REPS repetitions per configuration.
set -euo pipefail
cd "$(dirname "$0")/.."
REPS_SMALL=${REPS_SMALL:-5}
REPS_LARGE=${REPS_LARGE:-3}
OUT=${OUT:-results/openmined.jsonl}
: > "$OUT"

run_case() {
  local n=$1 overlap=$2 reveal=$3 ds=$4
  local offset=$(( n - overlap ))
  export SERVER_SET_SIZE=$n SERVER_SET_OFFSET=0 \
         CLIENT_SET_SIZE=$n CLIENT_SET_OFFSET=$offset \
         EXPECTED_INTERSECTION=$overlap \
         PSI_REVEAL=$reveal PSI_DATA_STRUCTURE=$ds PSI_FPR=${PSI_FPR:-1e-9}
  local reps=$5
  docker compose up -d --wait psi-server >/dev/null 2>&1
  for i in $(seq 1 "$reps"); do
    RUN_LABEL="n=${n} reveal=${reveal} ds=${ds} rep=${i}" \
      timeout 1800 docker compose run --rm -T psi-client 2>/dev/null | tee -a "$OUT"
  done
  docker compose down >/dev/null 2>&1
}

for n in 10000 100000; do
  overlap=$(( n / 10 ))
  reps=$REPS_SMALL
  [ "$n" -ge 100000 ] && reps=$REPS_LARGE
  echo ">> n=$n overlap=$overlap reps=$reps"
  run_case "$n" "$overlap" true  GCS "$reps"
  run_case "$n" "$overlap" false GCS "$reps"
done
echo "wrote $OUT"
