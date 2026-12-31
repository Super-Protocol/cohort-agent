# 2026-12-30 — the recorded session, on the application

One arc, five organizations, two clouds, recorded in real time on the application
SUP-1312 and SUP-1313 built — the Session Room, the Organization Console and
Receipts — and published here as the nodes served it. `s-cohort/` is the receipt
bundle exactly as `cohort-agent verify --from` assembled it from the five hosts;
`anchor/` is each node's deployed organization pack minus `credentials`.

```bash
pnpm nx run @cohort-agent/verify:build
node apps/verify/dist/cli.js verify recordings/2026-12-30/s-cohort \
  --trust recordings/2026-12-30/anchor
```

VERIFIED, exit code 0, offline, with no stand and no network.

This recording replaces the 2026-12-28 one for the pitch: that session ran the
audit board the application retired, and its five nodes no longer exist. Both are
kept, because a recording is the evidence of what ran on the day it ran.

## What ran

| organization | cloud | hostname | listing version | evidence digest |
|---|---|---|---|---|
| Pharma | `cohort-rec-a` | `cohort-rec-pharma.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.8 | `b552a2eaade3…` |
| Clinic | `cohort-rec-b` | `cohort-rec-clinic.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.8 | `b552a2eaade3…` |
| Laboratory A | `cohort-rec-b` | `cohort-rec-lab-a.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.8 | `b552a2eaade3…` |
| Laboratory B | `cohort-rec-b` | `cohort-rec-lab-b.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.8 | `b552a2eaade3…` |
| Laboratory C | `cohort-rec-b` | `cohort-rec-lab-c.conf-apps.superprotocol.dev` | `cohort-agent` **0.1.8-labc.1** | `b131e9cf9724…` |

Cloud build `api-pin-077ba74c` on both clouds. 0.1.8 is pinned to `main` at
`a262f38` and 0.1.8-labc.1 to `demo/lab-c-patch` at `aa196ba` — the same trunk
plus the one line in `packages/egress/src/rules/k-threshold.ts`. Every one of the
five published evidence that the marketplace reports as `matchesExpected: true`
against the digest its own listing version declares. The model is
`qwen/qwen3-coder-next` on `api.router.superprotocol.com`, in the Clinic's pack
only.

The Clinic was deployed first and was alone in the network for twenty minutes;
Laboratories A, B and C were deployed from the marketplace after it was already
serving and before the sponsor existed, which is what makes "the laboratories
were not in the network" checkable rather than asserted. The sponsor was last,
and its own node started the session when its Pod came up.

## The arc, by its own receipts

| | UTC |
|---|---|
| Pharma → Clinic ADMITTED, `CohortCriteria` crosses | 15:03:30.7 |
| the Clinic reasons inside its perimeter — 121 model calls, 124 record reads | to 15:05:42.5 |
| Laboratory A ADMITTED | 15:05:58.3 |
| Laboratory B DECLINED — `counter-proposal of 50: Forbidden by within-passport-ceiling` | 15:06:33.9 |
| Laboratory C BLOCKED — `digest.not-approved`, 0 bytes of payload | 15:08:19.4 |
| `LabRequest` crosses | 15:08:19.7 |
| `PsiRound` crosses | 15:08:21.8 |
| `CohortResult` crosses, Pharma receives it | 15:09:23.2 |

Three outcomes from one pass, one `CohortResult`, and every outcome receipt
precedes the first `PsiRound`. The sponsor's screen reads **20 – 40**, over an
overlap of 31 the Clinic alone knows.

## Why there are refusals in here that are not decisions

The Clinic's handshake with a peer begins by reading that peer's Deployment
Evidence over the network, and on this stand that read fails intermittently:
`BLOCKED at attestation.tls-pin — pin.transport: … could not be read`. Forty-seven
such receipts are in this bundle — the Clinic against Laboratory A three times,
Laboratory B seven, Laboratory C twenty-one and Pharma twelve, and the sponsor
against the Clinic four — and every one of them is a retry the node then made
again, which is the behaviour SUP-1285
put there: an exchange refused for an environment reason is retried until it
reaches a decision. Each of those peers subsequently reached one, and those are
the four outcomes above.

They are published rather than filtered because a bundle is what the nodes wrote.
What a reader should take from them is the opposite of a fault: the gateway was
flaky for two minutes and the session still produced one answer, and nothing was
sent to anybody whose evidence had not been read first.

One consequence is worth knowing before reading the transcript: the Clinic asked
Laboratory C twenty-two times, and only the last of those is a decision. The
camera form of `verify` names that one — **digest not approved** — because it
reads a pair's reason off the round the pair ended on rather than off the
twenty-one retries underneath it (SUP-1361; before that fix the line read `pin
transport`, the briefest reason among all of the pair's refusals). The decisive
refusal is in the bundle in full, and in `--verbose`:

```
clinic -> cohort-rec-lab-c…: BLOCKED at attestation.digest — digest.not-approved:
  cohort-rec-lab-c… attests to b131e9cf9724…, which this organization has not
  approved for cloud build api-pin-077ba74c
```

The Clinic's own screen says it in the product's words: *Running an unapproved
version. Stopped before any data moved.*

## Why the anchor is here and what is not in it

`verify --trust` holds a bundle's officer keys and pinned roots to something
outside the bundle. This repository's `policies/` publishes the officer keys of
the demonstration packs and no roots — a pinned root is a certificate a human
verified a TEE quote for against a live control plane, so it enters a pack at
deploy time. The five packs these nodes actually ran with are therefore published
beside the bundle.

Each is the deployed pack minus `credentials`, produced by `anchorPackFrom`:
`credentials.modelApiKey` is the Confidential Router key, which travels in the
Clinic's organization pack and nowhere else. `trust` is untouched, signature
included — it is the bytes the officer signed, and comparing them with the copy
in the bundle is the whole job of an anchor.
