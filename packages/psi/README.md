# @cohort-agent/psi

The private-set-intersection party. One interface, `PsiParty`, over `@openmined/psi.js` 2.0.6 in
the configuration SUP-1239 measured and architecture section 5.4 fixes: ECDH-PSI over NIST P-256,
`DataStructure::Raw`, `revealIntersection = false` on both sides, a client key that lives exactly
as long as the session.

```ts
const client = await createPsiClient({ inputs: hashedIdentifiers, peerSetSize: 2_000 });
const round2 = await sendRound1(client.createRound1()); // through the egress gateway
const cardinality = client.readCardinality(round2);
client.close();
```

## What it is

Two messages. Round 1 is the client's set blinded under its session key; round 2 is the server's
setup message and its response, framed together in one opaque payload. The client learns one
number — how many of **its own** identifiers the peer also holds — and the server learns nothing:
it sorts its response (`psi_server.cpp`, v2.0.6) so no match maps back to a client item, and it
refuses a request whose `revealIntersection` flag disagrees with its own. `psi-cardinality` in the
boundary model is exactly that flag.

The package is the one seam ADR-002 asks for: nothing from the library appears in the public type
of a party, so the WebAssembly binding can be replaced by a native one without touching `apps/node`.
`library.ts` is the only file that names `@openmined/psi.js`.

## What it refuses, and why

- **Inputs that are not hashed.** Every identifier must be a lower-case sha-256 hex digest. The
  application hashes before PSI (architecture 5.4) and this is where that stops being a convention:
  a caller that forgot the hash is refused instead of handing a record number to the protocol.
- **Duplicates.** In cardinality mode the client learns how many of its own items matched, so a set
  holding one identifier twice would report two matches for one patient. Deduplicating silently
  would hide the caller's bug behind a number that looks right.
- **Sets over the limit.** `max(nClient, nServer) > floor(sqrt(INT64_MAX × fpr))` — 96,038 at the
  default rate — is refused before the library is called. `GCS::Create` overflows an `int64_t`
  above that (measured, SUP-1239); this package asks for `Raw`, which has no such arithmetic, so
  the guard is defence in depth that survives a swapped container or binding.
- **A second round under one key.** A session is a key. Upstream's `SECURITY.md` is explicit that a
  reused client key lets the server watch members join and leave the client's set across runs, so
  there is no constructor that takes one.

## Errors

The WebAssembly binding reports every failure as `Error: Assertion failed` or an embind
`BindingError` naming a C++ type, so the node cannot put the library's message in a receipt and
expect it to mean anything. Every call into the library goes through one wrapper and comes back as
a `PsiError` carrying the **step** — `guard`, `setup`, `round-1`, `round-2`, `cardinality`,
`frames`, `state` — with the library's own text kept in `libraryMessage`, for a log line and
nowhere else.

## What is public, and stays public

Set sizes are inferable from message lengths in every candidate protocol, so they are not a secret
this package can keep. `PsiRound` carries no sizes, `inputSizeBucket` is what a receipt records
(`psi.input_size_self_bucket`), and the storyboard may not claim sizes are hidden (ADR-008). The
cardinality itself is bounded by the egress gateway, not here: `packages/egress` suppresses it
below the admitted `k` and rounds it into the admitted bucket.

## Performance

Linear in the larger set, measured on `sp-agent-house` (SUP-1239): ~29 s at 10k × 10k, ~291 s at
100k × 100k with the WebAssembly binding. The storyboard's cohorts — hundreds to a few thousand
identifiers — take seconds. The setup message is the expensive part and depends only on the
server's set and key, so `createPsiServer` computes it at session start; with `Raw` it is
byte-identical whatever client size it was asked for, which this package's tests pin.
