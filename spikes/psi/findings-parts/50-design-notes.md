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
