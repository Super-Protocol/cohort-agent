#!/usr/bin/env bash
# private-join-and-compute benchmark. The upstream CLIs use gRPC
# LocalCredentials(LOCAL_TCP) — no TLS, and the peer must look like loopback —
# so stunnel terminates TLS 1.3 on both ends and each binary keeps talking to
# 127.0.0.1, exactly the deployment shape upstream's comment points at
# ("Consider grpc::SslServerCredentials if not running locally").
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=${OUT:-results/pjc.jsonl}
REPS=${REPS:-2}
CLIENT_TIMEOUT=${CLIENT_TIMEOUT:-1800}
MODULUS=${MODULUS:-1536}
NET=psi-pjc-net
IMAGE=psi-spike/pjc:1727ca6
: > "$OUT"

cleanup() {
  docker rm -f pjc-server >/dev/null 2>&1 || true
  docker network rm $NET >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
docker network create $NET >/dev/null

run_case() {
  local n=$1
  local overlap=$(( n / 10 ))
  local dir=$ROOT/results/data/pjc-$n
  rm -rf "$dir"; mkdir -p "$dir"
  node bench/gen-data.mjs "$n" "$overlap" "$dir" >/dev/null
  sed 's/PEER_HOST/pjc-server/' bench/stunnel/pjc-client.conf > "$dir/stunnel-client.conf"
  echo ">> n=$n overlap=$overlap"

  for i in $(seq 1 "$REPS"); do
    # The server exits after one completed protocol run, so it is restarted
    # per repetition.
    docker rm -f pjc-server >/dev/null 2>&1 || true
    docker run -d --name pjc-server --network $NET --network-alias psi-server \
      -v "$ROOT/certs:/certs:ro" -v "$dir:/data:ro" -v "$ROOT/bench/stunnel:/stunnel:ro" \
      $IMAGE bash -c "stunnel /stunnel/pjc-server.conf & exec server \
        --server_data_file=/data/pjc-server.csv --port=127.0.0.1:10501" >/dev/null
    for _ in $(seq 1 600); do
      docker logs pjc-server 2>&1 | grep -q "listening on" && break
      sleep 1
    done

    timeout $(( CLIENT_TIMEOUT + 60 )) docker run --rm --network $NET \
      -v "$ROOT/certs:/certs:ro" -v "$dir:/data:ro" -v "$ROOT/bench:/bench:ro" \
      -v "$dir/stunnel-client.conf:/sc.conf:ro" \
      -e STUNNEL_LOG=/tmp/stunnel.log \
      $IMAGE bash -c "stunnel /sc.conf > /tmp/stunnel.log 2>&1 & sleep 1; \
        timeout $CLIENT_TIMEOUT python3 -I /bench/pjc-client-wrap.py $n $overlap $overlap $MODULUS" \
      > "$dir/client-$i.json" 2>"$dir/client-$i.err" || true
    python3 -c "
import json,sys
raw=open('$dir/client-$i.json').read().strip()
try: d=json.loads(raw.splitlines()[-1])
except Exception: d={'library':'private-join-and-compute@1727ca6','n':$n,'exit_code':-1,'error':open('$dir/client-$i.err').read()[-600:]}
d['rep']=$i; print(json.dumps(d))" | tee -a "$OUT"
    docker logs pjc-server > "$dir/server-$i.log" 2>&1 || true
    docker rm -f pjc-server >/dev/null 2>&1 || true
  done
}

for n in ${PJC_SIZES:-10000 100000}; do run_case "$n"; done
echo "wrote $OUT"
