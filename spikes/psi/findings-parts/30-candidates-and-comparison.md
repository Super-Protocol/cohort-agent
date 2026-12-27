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
