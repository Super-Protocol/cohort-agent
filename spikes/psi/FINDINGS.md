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


## Recommendation

**Ship OpenMined PSI — `@openmined/psi.js` 2.0.6 from npm — configured with
`DataStructure::Raw` and `revealIntersection = false`.**

This is also the default `docs/architecture.md` already carries, so the design
document does not change; what changes is that it is now a measured choice with
a named configuration, a known ceiling and two defects to steer around.

### Why, in the order the reasons actually matter

1. **It is the only candidate that computes what the design asks for.** The
   boundary model's `outputKind: "psi-cardinality"` wants a count to threshold,
   not a list of patients. OpenMined has a cardinality-only mode in which the
   server sorts its response so the client *cannot* recover which of its items
   matched. APSI's receiver always learns which of its own items matched — in
   APSI there is nothing else to learn — so "the lab learns only a count" would
   be the application throwing away data it was handed, not a property of the
   protocol. SUP-1237's quality bar rules that out: *no stubs that pretend.*
   private-join-and-compute is cardinality-plus-sum by construction and would
   fit the privacy story, but see point 3.
2. **It is the only candidate with a Node binding.** `npm i`, a
   `package-lock.json` integrity hash, and nothing else in the image. APSI and
   private-join-and-compute each need a C++ sidecar or a native addon, which
   means a second toolchain inside the attested image for a capability used on
   one code path.
3. **private-join-and-compute does not work out of the box at these sizes.**
   Its reference client and server build gRPC channels with the default 4 MiB
   message limit, and the protocol's round-two message is about 6.9 MB at
   10,000 elements. Every run failed:
   `Received message larger than max (6860150 vs. 4194304)`. Raising the limit
   means patching upstream C++. Combined with having no releases, no tags, and
   a `master` that has not compiled since 2026-12-17, it is not a dependency for
   a public reference application.
4. **The performance gap is real and is a binding problem, not a protocol
   problem.** APSI answers a 10k-against-10k query in about 1.2 s; OpenMined's
   WebAssembly build takes about 29 s, and about 291 s at 100k × 100k — and it
   scales exactly linearly, so there is no surprise left in it. For the
   storyboard's cohort sizes (hundreds to a few thousand identifiers) that is
   seconds, which is fine. **It is not fine at 100k.** See "If the demo needs
   100k" below.

### The exact configuration

```js
import PSI from '@openmined/psi.js';          // 2.0.6, Apache-2.0
const psi = await PSI();

// Cardinality only: the server sorts its response, so the caller cannot
// recover which of its items matched. Both sides must agree or the server
// rejects the request.
const server = psi.server.createWithNewKey(false);
const client = psi.client.createWithNewKey(false);   // fresh key per session

// Raw: no false positives, and no `fpr` parameter, which is what both known
// defects depend on. `numClientInputs` is still required by the signature.
const setup = server.createSetupMessage(1e-9, numClientInputs, serverSet, psi.dataStructure.Raw);
```

`Raw` costs no time — 29.2 s at 10k and 291.8 s at 100k, against 29.2 s and
290.4 s for GCS — and about 40% more bytes end to end (10.5 MB against 7.1 MB at
100k), all of it in the setup message. It also runs the 100k × 100k case at
`fpr = 1e-9`, which GCS cannot.

`Raw` transmits the server's set as exact `H(x)^s` values rather than a lossy
filter. Neither form is invertible without the server's key, and both are
already "the server's set under the server's key", but `Raw` is the larger
disclosure of the two if that key ever leaks — on a short-lived per-session key
inside an attested workload that is an acceptable trade for removing false
positives and both defects.

### Build steps

Exactly what `spikes/psi/openmined/Dockerfile` does, and the reason for each
line:

```dockerfile
FROM node:22-bookworm-slim@sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6

WORKDIR /app
COPY package.json package-lock.json ./
# psi.js 2.0.6 declares protoc-gen-js, protoc-gen-ts, ts-protoc-gen and
# @grpc/grpc-js as RUNTIME dependencies: ~38 packages and eight adm-zip
# advisories for a bundle that requires only `crypto` and `fs`. Remove them,
# and prove the removal in the same layer by loading the library.
RUN npm ci --omit=dev --ignore-scripts \
 && rm -rf node_modules/protoc-gen-js node_modules/protoc-gen-ts \
           node_modules/ts-protoc-gen node_modules/@grpc node_modules/adm-zip \
 && node -e "import('@openmined/psi.js').then(m=>m.default()).then(p=>{if(!p.server)process.exit(1)})" \
 && npm cache clean --force
```

Pin in `package-lock.json`:

```
@openmined/psi.js 2.0.6
https://registry.npmjs.org/@openmined/psi.js/-/psi.js-2.0.6.tgz
sha512-ZJVe0AXGx5cvSaHbVGBiV1UEDLzWU0S8KYqKux6l1b8/9nYMhrthKuPNGdRT5VBBLj161xsZiwV27AQuxnKUrQ==
```

Not 2.0.7: the tag exists on GitHub but was never published to npm, and its
changelog is dev-dependency bumps plus ARM64 CI. 2.0.6 is the current release
for our purposes.

### If the demo needs 100k × 100k live

It cannot be done with the WebAssembly binding — 291 s measured, and the client
blocks a core for about half of it. Three ways out, in the order I would try
them:

1. **Precompute the setup message.** It depends only on the server's set, its
   key and the declared client set size, so it can be built at startup and
   reused. That removes 78 s of the 291 s at 100k and 7.8 s of the 29 s at 10k —
   necessary, not sufficient.
2. **Keep the sets small.** A cohort query does not need every patient in the
   country; the criteria narrow it first. If the Clinic's candidate set is in
   the thousands, PSI is a few seconds and nothing else is needed.
3. **Build the library natively and put it behind a sidecar.** Same library,
   same wire protobufs, so nothing in the application's protocol changes — the
   Go, Python, Rust and C++ bindings all exist upstream, all Bazel-only.
   **This was not measured in this spike** and should not be assumed: the
   out-of-bounds write in §2 above is a *heap* overflow in a native build
   rather than a WASM trap, so a native binding needs that defect closed or
   parameter-guarded before it is safer than the slow option, not after.

The question this spike does not answer is therefore narrow and well-defined:
how fast is the same library with a native binding, and is the Bazel build
reproducible enough for an attested image? That is a follow-up spike, not a
blocker for stage 2 — the application's PSI package is a thin wrapper over two
protobuf messages, so swapping the binding underneath it later touches one file.

## Measurements

Median of the repetitions in each row, because one container cold start
should not move a headline number. `correct` compares the measured
result against the known expected intersection in every repetition.
The 100k GCS rows are at `fpr = 1e-6` because `1e-9` does not run at
that size — see the defects below. The `Raw` rows are the recommended
configuration.

### OpenMined PSI 2.0.6 — `@openmined/psi.js`, WebAssembly

| n (both sides) | container | fpr | mode | reps | correct | server setup | server process | client request | client intersect | total | on the wire | host load |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10,000 | `GCS` | 1e-9 | intersection | 5 | yes | 7.8 s | 6.7 s | 7.8 s | 6.8 s | 29.2 s | 738 KB | 1.72 |
| 10,000 | `GCS` | 1e-9 | cardinality | 5 | yes | 7.8 s | 6.7 s | 7.9 s | 6.7 s | 29.2 s | 738 KB | 1.17 |
| 100,000 | `GCS` | 1e-6 | intersection | 3 | yes | 78.0 s | 66.9 s | 78.5 s | 67.0 s | 290.4 s | 7.1 MB | 1.09 |
| 100,000 | `GCS` | 1e-6 | cardinality | 3 | yes | 78.0 s | 67.1 s | 78.4 s | 67.1 s | 290.8 s | 7.1 MB | 1.21 |
| 10,000 | `Raw` | 1e-9 | intersection | 3 | yes | 7.9 s | 6.7 s | 7.9 s | 6.8 s | 29.3 s | 1.0 MB | 1.12 |
| 10,000 | `Raw` | 1e-9 | cardinality | 3 | yes | 7.9 s | 6.7 s | 7.8 s | 6.8 s | 29.2 s | 1.0 MB | 1.09 |
| 100,000 | `Raw` | 1e-9 | intersection | 2 | yes | 78.5 s | 67.0 s | 78.4 s | 67.3 s | 291.4 s | 10.0 MB | 1.1 |
| 100,000 | `Raw` | 1e-9 | cardinality | 2 | yes | 78.3 s | 67.2 s | 78.5 s | 67.3 s | 291.5 s | 10.0 MB | 1.1 |

### Microsoft APSI 2.0.0

| sender set | receiver set | params | reps | matches correct | SenderDB build | online query | R→S | S→R | host load |
|---|---|---|---|---|---|---|---|---|---|
| 10,000 | 10,000 | `1M-11041.json` | 3 | yes | 1.3 s | 1.2 s | 2.0 MB | 1.0 MB | 1.2 |
| 100,000 | 11,041 | `1M-11041.json` | 3 | yes | 2.4 s | 1.3 s | 2.0 MB | 1.8 MB | 1.46 |
| 100,000 | 1 | `100K-1.json` | 3 | yes | 1.4 s | 123 ms | 209 KB | 228 KB | 1.39 |

### private-join-and-compute @1727ca6

| n (both sides) | reps | ok | cardinality correct | Paillier keygen | round 1 | rounds 2–3 | total | C→S | S→C | host load |
|---|---|---|---|---|---|---|---|---|---|---|
| 1,000 | 2 | yes | yes | 31.1 s | 625 ms | 4.4 s | 36.2 s | 671 KB | 53 KB | 2.4 |
| 5,000 | 2 | yes | yes | 29.1 s | 3.0 s | 21.5 s | 53.6 s | 3.3 MB | 260 KB | 2.4 |
| 10,000 | 2 | **NO** | **NO** | 15.5 s | 6.0 s | — | 58.6 s | 6.5 MB | 518 KB | 1.8 |

> n=10000 failed: `Client: Waiting for encrypted intersection sum... Client::ExecuteProtocol: failed to ReEncryptSet: INTERNAL: GrpcClientMessageSink: Failed to send message, error code: 8, error_message: SERVER: Received message larger than max (6860150 vs. 4194304)`

| 100,000 | 2 | **NO** | **NO** | 15.5 s | — | — | 75.6 s | 1 KB | 5.1 MB | 2.7 |

> n=100000 failed: `Client: Waiting for response and encrypted set from the server... Client::ExecuteProtocol: failed to StartProtocol: INTERNAL: GrpcClientMessageSink: Failed to send message, error code: 8, error_message: CLIENT: Received message larger than max (5300015 vs. 4194304)`


## Candidates

### OpenMined PSI — `@openmined/psi.js` 2.0.6

ECDH-PSI (DDH) over NIST P-256 with SHA-256 hash-to-curve, using Google's
`ECCommutativeCipher` vendored from private-join-and-compute, compiled to
WebAssembly and published to npm. Three containers for the server's set are
selectable: Golomb Compressed Sets (default), Bloom filter, and `Raw`.

### Microsoft APSI 2.0.0

Asymmetric (unbalanced) PSI: an OPRF on the receiver's items, then a
homomorphically evaluated matching polynomial over Microsoft SEAL (BFV).
Designed for a **large sender set and a small receiver set** — the sender's
database can be millions of items while the receiver queries a handful.

### Google private-join-and-compute

Private intersection-**sum**: ECDH-style commutative encryption over
secp384r1 (SSWU hash-to-curve) plus Paillier homomorphic encryption, so the
client learns the intersection *cardinality* and the *sum* of the values the
client attached to the matching identifiers — never the identifiers themselves.

## Comparison

### What each one computes

| | OpenMined PSI 2.0.6 | APSI 2.0.0 | private-join-and-compute |
|---|---|---|---|
| Output to the querying side | the intersection, **or** its cardinality (a constructor flag) | the intersection (and optional labels) | cardinality **and** the sum of client-side values — nothing else |
| Output to the other side | nothing | nothing | nothing |
| 10k × 10k, measured | yes, 29.2 s | yes, 1.2 s | **no** — the reference CLIs die on gRPC's 4 MiB default message limit |
| 100k × 100k, measured | yes, 290.4 s (and only at `fpr` ≥ ~1e-6, see the defects below) | **no** — no shipped parameter set admits a receiver above 11,041 items | **no** — same 4 MiB wall, already in round one |
| Largest size that completed | 100,000 | sender 100,000 (receiver ≤ 11,041) | 5,000 |
| Cardinality-only mode | yes, native | no (the receiver always learns which of its own items matched) | that *is* the mode |

The Cohort Agent egress gateway needs a **count to threshold**, not a list of
patients, so a native cardinality-only mode is worth more here than a fast
intersection.

### Security assumptions and leakage

| | OpenMined PSI | APSI | private-join-and-compute |
|---|---|---|---|
| Adversary model | semi-honest | semi-honest, **confidentiality only** | semi-honest |
| Assumed public | both set sizes | the receiver's exact item count (the OPRF request length gives it away) | both set sizes |
| Response integrity | none — the protocol does not bind a response to a sender | **none, and exploitable**: with matching polynomials, anyone who can write to the receiver's connection can make it report arbitrary matches, using only the public `PSIParams` and no key material | none |
| Repeated-query leakage | coordinated clients can enumerate a small domain; reusing the client key lets the server detect changes in the client's set | a peer that may query repeatedly gets an evaluation oracle for the sender's polynomials and can recover them | intersection-sum over related inputs leaks (see Guo et al., USENIX '22) |
| Needs an authenticated channel | yes | **yes, mandatory** — upstream says so explicitly | yes |

None of the three is secure against a malicious peer, and all three require the
transport to authenticate the peer. That requirement is already met by the
application's design: the Cohort Agent handshake verifies the peer's Deployment
Evidence and approved digest in both directions before any PSI message is sent,
and PSI runs only inside that channel. **The peer attestation is not an extra —
for every one of these libraries it is what makes the protocol's assumptions
hold.**

APSI's integrity gap is sharper than the other two and deserves a line in the
design document: its own README states that a party able to write to the
receiver's connection can forge arbitrary matches with no key material at all.

### Bindings for a Node service

| | OpenMined PSI | APSI | private-join-and-compute |
|---|---|---|---|
| Node binding | **first-party, published to npm** (`@openmined/psi.js`, WASM) | none | none |
| Other bindings | C++, Go, Python, Rust (all Bazel-only) | C++ only | C++ only (plus a Java/Python tree in-repo) |
| What a Node service must do | `npm i` | build the C++ CLIs and run them as a sidecar, or write a C++ addon | build the C++ CLIs and run them as a sidecar, or write a C++ addon |

### Build reproducibility inside an attested image

| | OpenMined PSI | APSI | private-join-and-compute |
|---|---|---|---|
| Build system | none needed — prebuilt WASM from npm, pinned by `package-lock.json` integrity hash | CMake + vcpkg manifest mode, `builtin-baseline` pins the whole dependency set | Bazel 8.0.1 + bzlmod, all deps pinned in `MODULE.bazel` |
| Network at build time | npm registry | GitHub + vcpkg sources | Bazel Central Registry + GitHub + a `git_override` on boringssl |
| Upstream version to pin | npm `2.0.6` (`sha512-ZJVe0A…`) | git tag `v2.0.0` | **no releases, no tags** — a bare commit SHA |
| Build cost here (8 vCPU, cold, and the two C++ builds overlapped, so take them as indicative) | ~25 s, image 83 MB | ~5 min, image 65 MB | ~20 min, image 72 MB |
| Pitfalls found | `@openmined/psi.js` declares its protobuf codegen toolchain (`protoc-gen-js`, `protoc-gen-ts`, `ts-protoc-gen`, `@grpc/grpc-js`) as **runtime** dependencies, pulling ~38 packages and eight `adm-zip` advisories into the image. The published Node bundle requires nothing but `crypto` and `fs`, so they can be deleted — `openmined/Dockerfile` does, and proves it in the same layer by loading the library afterwards. | none; `cmake --preset linux-release` built clean first time | **master does not compile.** Commit `62a448d` (2026-12-17) added `ABSL_UNSAFE_BUFFERS_BEGIN/END` to `data_util.cc` without bumping the abseil `MODULE.bazel` pins (20250814.0), which does not define them. Every commit from `62a448d` to HEAD fails with `'ABSL_UNSAFE_BUFFERS_BEGIN' does not name a type`. The last buildable commit is `1727ca6` (2026-12-12). |

### License and maintenance

| | OpenMined PSI | APSI | private-join-and-compute |
|---|---|---|---|
| License | Apache-2.0 | MIT | Apache-2.0 |
| Stars | 154 | 220 | 864 |
| Latest release | `v2.0.7`, 2026-09-22 (npm still on `2.0.6`; `v2.0.7` is dev-dependency bumps and ARM64 CI only) | `v2.0.0`, 2026-10-21 — a real feature release (match tags, SEAL 4.7) | **none ever** |
| Commits in 2026 | 1 | 100 | 9, all "No public description" copybara exports |
| Open issues | 6 | 0 | 16 |
| Health read | quiet but alive; the protocol is small and stable, the binding is the moving part | the healthiest of the three, actively developed by Microsoft Research | an internal Google export dropped over the wall; nobody is watching whether the public tree compiles |


## Two defects found in `@openmined/psi.js` 2.0.6

Both were found by running it, both are specific to **Golomb Compressed Sets**
— the library's *default* container — and both are reachable from parameter
values the API documents as valid. `bench/probe-openmined-limit.mjs` reproduces
them one case per process (a failure leaves the WASM module unusable, so cases
cannot share one); `results/openmined-limit.jsonl` holds the raw output.

### 1. `num_client_inputs` above `sqrt(INT64_MAX × fpr)` overflows and fails

`PsiServer::CreateSetupMessage` divides the caller's false-positive rate by the
client set size (`corrected_fpr = fpr / num_client_inputs`,
`psi_server.cpp:105`), and `GCS::Create` then computes
`hash_range = static_cast<int64_t>(max(num_client_inputs, num_server_inputs) / corrected_fpr)`
(`gcs.cpp:44`). When the client set is the larger of the two that is `n² / fpr`,
which crosses `INT64_MAX` at `n > sqrt((2^63 − 1) × fpr)`. At the default
`fpr = 1e-9` that predicts **96,038**, and the measured boundary is exactly
96,038:

| server set | `num_client_inputs` | fpr | container | result |
|---|---|---|---|---|
| 1,000 | 96,038 | 1e-9 | GCS | ok |
| 1,000 | **96,039** | 1e-9 | GCS | `Error: Assertion failed` |
| 1,000 | 96,039 | 1e-9 | `Raw` | ok |
| 1,000 | 100,000 | 1e-6 | GCS | ok |
| 1,000 | 1,000,000 | 1e-3 | GCS | ok |

**The 100k × 100k case this spike was asked to measure does not run at all with
GCS at `fpr = 1e-9`** — which is why the 100k rows above are at `1e-6`.

### 2. An out-of-bounds write in the Golomb coder, well below that limit

With a **small** server set and a large client set, GCS does not fail cleanly —
it traps:

| server set | `num_client_inputs` | fpr | container | result |
|---|---|---|---|---|
| 100 | 42,000 | 1e-9 | GCS | ok |
| 100 | **43,000** | 1e-9 | GCS | `RuntimeError: memory access out of bounds` |
| 100 | 43,000 | 1e-9 | `BloomFilter` | ok (351 KB setup message) |
| 100 | 43,000 | 1e-9 | `Raw` | ok (3.5 KB setup message) |

43,000 is far below the 96,038 overflow limit, and `BloomFilter` — which is
handed the same `corrected_fpr` — is fine, so this is a second defect in
GCS-specific code: the bit-packing in `golomb_compress`
(`datastructure/golomb.cpp:47-85`), which sizes its output buffer with
`compressed.resize(DIV_CEIL(res_idx + len, CHAR_SIZE))` and then writes the
remainder byte by byte from a non-zero bit offset. The exact arithmetic was not
chased to the byte; what is measured is the trap and its boundary.

**In WebAssembly this traps. In a native build of the same code it is a heap
buffer overflow** — so the Go, Python and Rust bindings are in more danger here
than the WASM one, not less. The triggering shape, a small set meeting a large
one, is exactly a rare-disease cohort meeting a national laboratory.

### The consequence: ship `Raw`, not the default

`Raw` sidesteps both defects, and it is the better fit anyway:

- **No false positives at all.** GCS and `BloomFilter` are probabilistic; `Raw`
  compares the encrypted elements themselves. A cohort count that is exactly
  right matters more here than a smaller message, and it removes `fpr` — the
  parameter behind both defects — from the design entirely.
- **No time cost.** Measured side by side: 29.2 s at 10k and 291.8 s at 100k
  with `Raw`, against 29.2 s and 290.4 s with GCS. The elliptic-curve work
  dominates and the container only changes how the server's set is packed.
- The cost is message size, and only on the setup message: 35.0 bytes per server
  element against 5.6 for GCS, so 3.50 MB instead of 475 KB at 100k. The request
  and the response are 35 bytes per element either way, so the end-to-end total
  goes from 7.1 MB to 10.5 MB — about 40% more between two confidential clouds
  over TLS, which is not a constraint here.
- **And it runs the case GCS cannot.** 100k × 100k completes with `Raw` at
  `fpr = 1e-9`, the rate the design would actually want, because `Raw` never
  reaches the overflowing arithmetic.

The wrapper should still refuse out-of-range parameters rather than trust the
library — `max(nClient, nServer) ≤ sqrt(INT64_MAX × fpr)` is an exact bound and
cheap to unit-test against the boundary values above — but with `Raw` the guard
is defence in depth rather than the thing holding the feature up.

Both defects deserve an upstream issue. Neither has one today.

## Notes that affect the application design

These came out of reading the code and running it, and are worth carrying into
`docs/architecture.md`.

1. **OpenMined PSI is two messages, not three.** The client sends its blinded
   set; the server replies with the setup message and the response together.
   That maps onto exactly two `PsiRound` A2A messages (§5.1 of the architecture
   document). APSI needs three round trips (parameters, OPRF, query) and
   private-join-and-compute needs three.
2. **The server's setup message is cacheable, the response is not.** The setup
   message is a function of the server's set, the server's key and the *assumed*
   client set size only — it does not depend on the client's data. A node can
   compute it once per peer class and keep it, which removes 78 s of the
   measured 291 s at 100k and 7.9 s of the 29 s at 10k — a bit over a quarter of
   the wall clock, and more than half of what the server itself spends. The
   catch: with GCS or `BloomFilter` the container is sized for the assumed
   client set size, so caching means fixing a declared maximum and padding or
   rejecting above it. With `Raw` there is nothing to size, so the cached setup
   message is valid for any client set.
3. **`fpr` is per query, not per element.** `CreateSetupMessage(fpr, n, …)` sizes
   the container so that *any* query of `n` items has probability `fpr` of
   producing at least one false positive. `1e-9` costs little and makes a false
   cohort member effectively impossible. `DataStructure::Raw` has no false
   positives at all, at a much larger setup message.
4. **Cardinality mode is a different protocol run, not a filter on the result.**
   With `revealIntersection=false` the server *sorts* the response so the client
   cannot match response elements back to its own request. Verified in the
   library: a server built with `reveal=false` rejects a request whose reveal
   flag says otherwise, and `getIntersection` on such a response throws. This is
   the mode `outputKind: "psi-cardinality"` should use — a protocol-level
   restriction the demo can honestly claim, not a client-side courtesy.
5. **The client key must be fresh per session.** Upstream's SECURITY.md: if the
   client reuses its secret, the server (or anyone watching the ciphertext) can
   tell when members join or leave the client's set across runs. The passport is
   task-bound; the PSI key should be too.
6. **The WASM binding throws away every error message.** Measured, not read:
   a malformed request, a malformed response and a mismatched reveal flag all
   surface in Node as `Error: Assertion failed` or an embind `BindingError`
   complaining about `string_view`. The underlying `absl::Status` text never
   crosses the boundary. The node must therefore treat any PSI exception as
   opaque and record *its own* context in the receipt, because the library's
   will be useless. Worth an upstream issue.
7. **Both set sizes are public in every candidate.** `PsiRound` already excludes
   sizes from the typed envelope, but the sizes are inferable from the message
   lengths, so if the storyboard claims set sizes are hidden, the sets need
   padding to a declared bucket. Padding is cheap in ECDH-PSI (one point per
   dummy element) and is not implemented by any of the three libraries.

## Others considered and not measured

The brief allows adding candidates that are maintained and permissively
licensed. Four were checked and none of them earned a build:

| Project | License | State | Why not |
|---|---|---|---|
| [`secretflow/psi`](https://github.com/secretflow/psi) | Apache-2.0 | alive (pushed 2026-11-24, 57 stars) | The strongest technical alternative — ECDH-PSI, KKRT, RR22 and an unbalanced mode in one library. C++ with Python bindings only; from Node it costs exactly what APSI costs, a sidecar, and it drags the SecretFlow Bazel world into the image for protocols this application does not need. |
| [`Visa-Research/volepsi`](https://github.com/Visa-Research/volepsi) | MIT | **archived** 2025-09 | Archived upstream. Not a dependency for a public reference application. |
| [`osu-crypto/libPSI`](https://github.com/osu-crypto/libPSI) | **unclear** (GitHub reports no recognised license) | last push 2024-12 | Research code, no release, and the license question alone disqualifies it for something that is going public. |
| npm registry, searched for PSI packages | — | — | `@openmined/psi.js` is the only private-set-intersection library published to npm at all. Everything else called `psi` there is PageSpeed Insights or a design system. |
