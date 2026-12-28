# 2026-12-28 — the recorded session

One arc, five organizations, two clouds, recorded in real time and published
here as the nodes served it. `s-cohort/` is the receipt bundle exactly as
`cohort-agent verify --from` assembled it from the five hosts; `anchor/` is each
node's deployed organization pack minus `credentials`.

```bash
pnpm nx run @cohort-agent/verify:build
node apps/verify/dist/cli.js verify recordings/2026-12-28/s-cohort \
  --trust recordings/2026-12-28/anchor
```

VERIFIED, exit code 0, offline, with no stand and no network.

## What ran

| organization | cloud | hostname | listing version | evidence digest |
|---|---|---|---|---|
| Pharma | `cohort-rec-a` | `cohort-rec-pharma.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.6 | `6aebb6db0e35…` |
| Clinic | `cohort-rec-b` | `cohort-rec-clinic.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.6 | `6aebb6db0e35…` |
| Laboratory A | `cohort-rec-b` | `cohort-rec-lab-a.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.6 | `6aebb6db0e35…` |
| Laboratory B | `cohort-rec-b` | `cohort-rec-lab-b.conf-apps.superprotocol.dev` | `cohort-agent` 0.1.6 | `6aebb6db0e35…` |
| Laboratory C | `cohort-rec-b` | `cohort-rec-lab-c.conf-apps.superprotocol.dev` | `cohort-agent` **0.1.6-labc.1** | `a07a53b0a166…` |

Cloud build `api-pin-077ba74c` on both clouds. 0.1.6 is pinned to `main` at
`9494f8d` and 0.1.6-labc.1 to `demo/lab-c-patch` at `5f48138` — the same trunk
plus the one line in `packages/egress/src/rules/k-threshold.ts`. The model is
`qwen/qwen3-coder-next` on `api.router.superprotocol.com`, in the Clinic's pack
only.

Laboratories A, B and C were deployed from the marketplace after the Clinic was
already serving and before the sponsor existed, which is what makes "the
laboratories were not in the network" checkable rather than asserted.

## The arc, by its own receipts

| | UTC |
|---|---|
| Pharma → Clinic ADMITTED, `CohortCriteria` crosses | 20:39:35.5 |
| the Clinic reasons inside its perimeter — 121 model calls, 120 notes | to 20:41:46.5 |
| Laboratory A ADMITTED | 20:41:46.5 |
| Laboratory B DECLINED — `counter-proposal of 50: Forbidden by within-passport-ceiling` | 20:41:47.1 |
| Laboratory C BLOCKED — `digest.not-approved`, 0 bytes of payload | 20:41:47.2 |
| `LabRequest` crosses | 20:41:47.5 |
| `PsiRound` crosses | 20:41:49.8 |
| `CohortResult` crosses, Pharma receives it | 20:41:50.4 |

Three outcomes from one pass, one `CohortResult`, and every outcome receipt
precedes the first `PsiRound`.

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
