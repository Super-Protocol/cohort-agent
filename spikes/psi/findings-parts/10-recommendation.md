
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
