# PSI library spike — comparison, measurements, recommendation (SUP-1239)

Stage 1 of SUP-1237. Time-boxed spike. Everything below was measured on the
agent host; nothing is quoted from a paper or a README.

## Environment

| | |
|---|---|
| Host | `sp-agent-house`, the Super Protocol agent runtime |
| CPU | Intel Xeon Platinum 8370C @ 2.80 GHz, 8 vCPU |
| Memory | 31 GiB |
| OS | Ubuntu 24.04.4 LTS, kernel 6.17.0-1022-azure |
| Docker | 29.7.2 |
| Node | 22.23.2 (image `node:22-bookworm-slim`, digest pinned) |
| Date | 2026-12-27 |

Every candidate runs in its own Docker image built from a base image pinned by
digest. Each measurement puts the two parties in **separate containers on a
private bridge network** and sends every protocol byte over **mutually
authenticated TLS 1.3** — a throwaway CA, a server leaf and a client leaf, both
ends verifying the other. The two C++ candidates speak plaintext protocols
(ZeroMQ, gRPC `LocalCredentials`), so `stunnel` terminates TLS on both ends for
them; the Node candidate speaks TLS natively.

Both sides derive their identifiers from the same generator —
`SHA-256("cohort-agent-spike-v1:" + n)`, hex — so the expected intersection is
known in advance and **every run is checked against it**. A row marked
"correct: yes" means the measured intersection equalled the expected one in
every repetition.
