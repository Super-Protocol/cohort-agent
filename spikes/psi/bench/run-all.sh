#!/usr/bin/env bash
# Waits for the private-join-and-compute image to finish building, then runs
# the three suites back to back on the same host so the numbers are comparable.
set -uo pipefail
cd "$(dirname "$0")/.."

echo "[$(date -Is)] waiting for psi-spike/pjc:1727ca6"
for _ in $(seq 1 360); do
  docker image inspect psi-spike/pjc:1727ca6 >/dev/null 2>&1 && { echo "[$(date -Is)] pjc image ready"; break; }
  grep -q "ERROR: failed to build" results/pjc-build.log 2>/dev/null && { echo "[$(date -Is)] pjc BUILD FAILED"; break; }
  sleep 10
done
# Let the build's page cache and any stragglers settle before measuring.
sleep 20

echo "[$(date -Is)] === openmined ==="
./bench/run-openmined.sh 2>&1 | tail -40
echo "[$(date -Is)] === apsi ==="
./bench/run-apsi.sh 2>&1 | tail -40
echo "[$(date -Is)] === pjc ==="
if docker image inspect psi-spike/pjc:1727ca6 >/dev/null 2>&1; then
  ./bench/run-pjc.sh 2>&1 | tail -40
else
  echo "skipped: image not built"
fi
echo "[$(date -Is)] === summary ==="
node bench/summarize.mjs
echo "[$(date -Is)] done"
