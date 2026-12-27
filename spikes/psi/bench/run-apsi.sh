#!/usr/bin/env bash
# APSI benchmark: sender and receiver in separate containers on a private
# bridge network. The APSI CLIs speak plain ZeroMQ, so stunnel terminates
# TLS 1.3 on both ends — which is what upstream prescribes for a deployment,
# since network::ZMQChannel offers neither authentication nor encryption.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=${OUT:-results/apsi.jsonl}
REPS=${REPS:-3}
THREADS=${THREADS:-$(nproc)}
NET=psi-apsi-net
IMAGE=psi-spike/apsi:2.0.0
: > "$OUT"

cleanup() {
  docker rm -f apsi-sender >/dev/null 2>&1 || true
  docker network rm $NET >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
docker network create $NET >/dev/null

run_case() {
  local sender_n=$1 receiver_n=$2 params=$3 label=$4
  local dir=$ROOT/results/data/apsi-${sender_n}-${receiver_n}
  rm -rf "$dir"; mkdir -p "$dir"
  node bench/gen-data.mjs "$sender_n" $(( sender_n / 10 )) "$dir" >/dev/null
  head -n "$receiver_n" "$dir/apsi-receiver.txt" > "$dir/query.txt"
  local expected
  expected=$(comm -12 <(sort "$dir/apsi-sender.csv") <(sort "$dir/query.txt") | wc -l)
  sed 's/PEER_HOST/apsi-sender/' bench/stunnel/client.conf > "$dir/stunnel-client.conf"

  echo ">> $label (params=$params, expected=$expected)"
  docker rm -f apsi-sender >/dev/null 2>&1 || true
  local t_db0 t_db1
  t_db0=$(date +%s.%N)
  docker run -d --name apsi-sender --network $NET --network-alias psi-server \
    -v "$ROOT/certs:/certs:ro" -v "$dir:/data:ro" -v "$ROOT/bench/stunnel:/stunnel:ro" \
    $IMAGE bash -c "stunnel /stunnel/server.conf & exec sender_cli -d /data/apsi-sender.csv \
      -p /opt/apsi-params/$params --port 1212 -t $THREADS -l info" >/dev/null
  for _ in $(seq 1 900); do
    docker logs apsi-sender 2>&1 | grep -q "Waiting for request" && break
    sleep 1
  done
  t_db1=$(date +%s.%N)
  local senderdb_ms
  senderdb_ms=$(python3 -c "print(round((${t_db1}-${t_db0})*1000,1))")

  for i in $(seq 1 "$REPS"); do
    timeout 1800 docker run --rm --network $NET \
      -v "$ROOT/certs:/certs:ro" -v "$dir:/data:ro" \
      -v "$dir/stunnel-client.conf:/sc.conf:ro" \
      $IMAGE bash -c "stunnel /sc.conf & sleep 1; exec receiver_cli \
        -q /data/query.txt -o /data/out.txt -a 127.0.0.1 --port 1212 -t $THREADS -l info" \
      > "$dir/receiver-$i.log" 2>&1 || true
    docker logs apsi-sender > "$dir/sender.log" 2>&1 || true
    python3 bench/parse-apsi.py "$label" "$sender_n" "$receiver_n" "$params" "$i" \
      "$expected" "$dir/receiver-$i.log" "$dir/sender.log" \
      | python3 -c "import sys,json;d=json.load(sys.stdin);d['senderdb_build_ms']=$senderdb_ms;print(json.dumps(d))" \
      | tee -a "$OUT"
  done
  docker rm -f apsi-sender >/dev/null 2>&1 || true
}

# Nearest shipped parameter sets. APSI ships none for a receiver set above
# 11041 items, which is why there is no 100k x 100k row.
run_case 10000  10000 1M-11041.json "sender=10k receiver=10k"
run_case 100000 11041 1M-11041.json "sender=100k receiver=11041"
run_case 100000 1     100K-1.json   "sender=100k receiver=1 (APSI's intended regime)"
echo "wrote $OUT"
