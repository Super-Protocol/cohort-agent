#!/usr/bin/env bash
# Throwaway CA + server/client leaf certs for the mutually authenticated TLS
# channel the benchmark runs over. Spike material only — the real application
# binds its channel to SPIFFE identities and Deployment Evidence.
set -euo pipefail
cd "$(dirname "$0")"
[ -f ca.crt ] && [ -f server.crt ] && [ -f client.crt ] && exit 0

openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -sha256 \
  -keyout ca.key -out ca.crt -subj "/CN=psi-spike-ca"

gen_leaf() {
  local name=$1 san=$2
  openssl req -newkey rsa:2048 -nodes -keyout "$name.key" -out "$name.csr" -subj "/CN=$name"
  openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -out "$name.crt" -days 3650 -sha256 \
    -extfile <(printf "subjectAltName=%s\nextendedKeyUsage=serverAuth,clientAuth\n" "$san")
  rm -f "$name.csr"
}

gen_leaf psi-server "DNS:psi-server,DNS:localhost,IP:127.0.0.1"
gen_leaf psi-client "DNS:psi-client"
mv psi-server.key server.key; mv psi-server.crt server.crt
mv psi-client.key client.key; mv psi-client.crt client.crt
chmod 644 ./*.key
