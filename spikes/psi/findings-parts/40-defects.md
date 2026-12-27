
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
