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

| | session | what it is |
|---|---|---|
| `2026-12-28` | `s-cohort` | the first full arc on the product, on listing 0.1.6 — five hosts, the audit board the application has since retired |
| `2026-12-30` | `s-cohort` | the same arc on 0.1.8, the version the pitch was cut from |
| `2027-01-01` | `s-01MB82W43RSS5KA560Q2SZAYVM` | on 0.2.4, the first session an **operator started and stopped** rather than one a node opens at start-up, and the first whose stop lands after every passport it presented had lapsed |
| `2027-01-01-0-2-5` | `s-01MB8HDAFZTCSD089H3G8FVDYR` | the same arc on 0.2.5, stopped fifteen minutes and forty-two seconds after its last span, and the round whose acceptance approves a digest no pack carries — so its bundle carries a trust section an officer applied rather than the one its pack was signed with (SUP-1452) |

Both `s-cohort` recordings are kept: a recording is the evidence of what ran on
the day it ran, and the clouds of the earlier ones no longer exist.

**A directory is named for the deployments it was recorded on, not only for the
day.** Two listing versions were rolled out on 2027-01-01, and the anchor beside a
bundle is the packs *its own* deployments ran with — `0.2.5`'s packs approve
different digests and their own nodes attest to different ones, so they are
different documents, even where the officer keys and the pinned roots in them are
the same. A second rollout on one date therefore gets its own dated directory with
its own `anchor/` rather than being filed beside the first under a shared one. The
suites above find a bundle wherever it is, one or two levels down.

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

## An anchor pack is the deployed pack minus `credentials`

That is the whole definition, and it is one subtraction for one reason. The
anchor reads four things out of a pack — `organization`, `officer.kid`,
`officer.jwk` and `trust.roots` — and a deployed pack carries more, including, for
an organization with a model dependency, `credentials.modelApiKey`: the Router API
key, which travels in the organization pack and nowhere else (architecture 1,
ADR-004 item 6). This repository is public.

So the field comes out before the pack is committed. `anchorPackFrom`
(`apps/verify/src/verify/anchor.ts`) is the transformation, the end-to-end suite
produces its anchor with it, and `loadTrustAnchor` refuses a pack that still
carries `credentials` — or any other credential, wherever it is nested — naming
the field rather than reading past it. The recordings gate above asserts the same
over everything committed here, so a pack somebody forgot to strip fails the PR
rather than publishing a live key (SUP-1295).

The subtraction is a **top-level** one, and that is the point of SUP-1296. Until
then the key lived in `trust.model` and the subtraction took that section out of
the signed object — which published a trust section that no longer matched its own
signature, and left the key in the receipt bundle regardless, because a node
archives the signed section verbatim into
`trust/<organization>.approved-digests.json` and `verify` re-checks the officer's
signature over those bytes. A credential inside the signature is a credential
nothing downstream can remove. So the key moved out of `trust` instead.

Everything else in the pack stays, `trust.model` and `trustSignature` included.
`trust.model` is the base path, the model name and the sampling settings — the
reproducibility claim, which the recording publishes on purpose. The anchor never
verifies the signature itself: the signed trust section travels in the bundle and
`verify` checks it there against the officer key published here, which is why the
published section has to be the bytes the officer signed rather than a subset of
them. Comparing the two is the whole job of an anchor.

## Nothing here is formatted or regenerated

A bundle is covered by `manifest.json`, file by file, and the trust sections in it
are covered by their officers' signatures. A formatter that rewrote one would
invalidate a hash and a human signature as a side effect of a lint run, so
`recordings` is excluded from Biome in `biome.json` for the same reason
`policies` is. Edit nothing under here by hand; a recording that needs changing
is re-recorded.
