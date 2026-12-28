# Recorded sessions

What the video shows, kept so that anybody can repeat the check from a fresh
clone. One directory per recording:

```
recordings/<date>/
  <session>/              the receipt bundle, exactly as the nodes published it
    manifest.json         the session id and the hash of every file under it
    spans/ signatures/ identity/ trust/ policies/ requests/ entities/ tokens/
  anchor/
    <organization>/pack.json   the anchor pack of each node that took part
```

Check one from the repository root:

```bash
pnpm nx run @cohort-agent/verify:build
node apps/verify/dist/cli.js verify recordings/<date>/<session> \
  --trust recordings/<date>/anchor --verbose
```

CI does the same on every commit, offline, over every bundle committed here
(`apps/verify/src/__tests__/recordings.spec.ts`, ADR-007 item 3). The closing
scene's claim is that a sceptic can repeat this, so the build repeats it.

## The anchor is why `--trust` points here

A bundle carries the officer-signed trust section it was verified against, and
that signature proves nothing on its own: the officer's public key travels with
the thing it signs. The anchor is what the bundle is held *to* — the officer keys
and the pinned cloud roots, published separately from the receipts.

`policies/` in this repository publishes the officer keys but no roots: a pinned
root is a certificate a human verified a TEE quote for against a live control
plane, so it enters a pack at deploy time and a committed template cannot carry
one. A recording therefore commits the packs its own clouds were deployed with,
as `anchor/<organization>/pack.json`, and `verify` reads the roots from there.

## An anchor pack is the deployed pack minus `trust.model`

That is the whole definition, and it is one subtraction for one reason. The
anchor reads four things out of a pack — `organization`, `officer.kid`,
`officer.jwk` and `trust.roots` — and a deployed pack carries more, including, for
an organization with a model dependency, `trust.model`: the Confidential Router's
base path, the model name, the sampling settings and **the Router API key**. The
key travels in the organization pack and nowhere else (architecture 1, ADR-004
item 6). This repository is public.

So the field comes out before the pack is committed. `anchorPackFrom`
(`apps/verify/src/verify/anchor.ts`) is the transformation, the end-to-end suite
produces its anchor with it, and `loadTrustAnchor` refuses a pack that still
carries `trust.model` — or any other credential — naming the field rather than
reading past it. The recordings gate above asserts the same over everything
committed here, so a pack somebody forgot to strip fails the PR rather than
publishing a live key (SUP-1295).

Everything else in the pack stays, `trustSignature` included. The anchor never
verifies that signature: the signed trust section travels in the bundle, in
`trust/<organization>.approved-digests.json`, and `verify` checks it there against
the officer key published here. Comparing the two is the whole job of an anchor.

## Nothing here is formatted or regenerated

A bundle is covered by `manifest.json`, file by file, and the trust sections in it
are covered by their officers' signatures. A formatter that rewrote one would
invalidate a hash and a human signature as a side effect of a lint run, so
`recordings` is excluded from Biome in `biome.json` for the same reason
`policies` is. Edit nothing under here by hand; a recording that needs changing
is re-recorded.
