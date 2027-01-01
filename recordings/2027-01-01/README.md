# 2027-01-01 — a session an operator started and stopped, on listing 0.2.4

One arc started from **Pharma's operator console** and stopped from the **Sessions
screen sixteen minutes after it finished**, on the five recording organizations
running `cohort-agent` 0.2.4 (SUP-1439). `s-01MB82W43RSS5KA560Q2SZAYVM/` is the
receipt bundle exactly as `cohort-agent verify --from` assembled it from the hosts
that serve it; `anchor/` is each node's deployed organization pack minus
`credentials`.

```bash
pnpm nx run @cohort-agent/verify:build
node apps/verify/dist/cli.js verify recordings/2027-01-01/s-01MB82W43RSS5KA560Q2SZAYVM \
  --trust recordings/2027-01-01/anchor
```

VERIFIED, exit code 0, offline, with no stand and no network.

**This is the first recording of a session an operator started rather than one a
node opens at start-up**, and it is here because on `0.2.2` such a session could not
be verified at all. Three defects stood between the two, all fixed on `main` before
this pin: SUP-1437 (an admitted message's payload was filed under the rendered
session rather than the one its own span names), SUP-1438 (after a Pod restart only
the rendered session's bundle was published) and SUP-1441 (`verify` judged every
passport chain at the end of the session window, so a stop written a quarter of an
hour after the arc expired chains that were valid when they were presented). The
seven passports this session presented expire between 07:51:49Z and 07:54:49Z and
the stop is at 07:55:51Z, so the session window ends **after every one of them**: on
`0.2.2` all seven would have read `passport.expired`, and here all seven verify and
narrow at every link. Nothing about the chains changed — `verify` now asks the
accepting node's own signed `passport.verify` receipt when each was presented,
instead of judging them all at the end of the window.

## What ran

| organization | cloud | hostname | listing version | evidence digest |
|---|---|---|---|---|
| Pharma | `cohort-rec-a` | `cohort-rec-pharma.conf-apps.superprotocol.dev` | `cohort-agent` 0.2.4 | `fe9ec6d4d6e0…` |
| Clinic | `cohort-rec-b` | `cohort-rec-clinic.conf-apps.superprotocol.dev` | `cohort-agent` 0.2.4 | `fe9ec6d4d6e0…` |
| Laboratory A | `cohort-rec-b` | `cohort-rec-lab-a.conf-apps.superprotocol.dev` | `cohort-agent` 0.2.4 | `fe9ec6d4d6e0…` |
| Laboratory B | `cohort-rec-b` | `cohort-rec-lab-b.conf-apps.superprotocol.dev` | `cohort-agent` 0.2.4 | `fe9ec6d4d6e0…` |
| Laboratory C | `cohort-rec-b` | `cohort-rec-lab-c.conf-apps.superprotocol.dev` | `cohort-agent` **0.2.4-labc.1** | `fb5232e359a2…` |

All five published `matchesExpected: true` against the number their own listing
version declares.

| | |
|---|---|
| started | 2027-01-01T07:36:49.541Z, from Pharma's console, by the operator |
| the arc's last span | 2027-01-01T07:39:50Z |
| stopped | 2027-01-01T07:55:51.856Z, from the Sessions screen, by the operator |
| spans | 311, over four hosts |
| Cedar decisions replayed | 26 of 26 |
| passport chains | 7, narrowing at every link |
| model calls | 121, under NeMo Guardrails 0.25.0 |

```
✓ clinic -> pharma  ADMITTED  boundary.admitted          Permitted by clinic-aggregates.
✓ clinic -> lab-a   ADMITTED  boundary.admitted          Permitted by clinic-aggregates.
✓ clinic -> lab-b   DECLINED  boundary.counter-proposal  counter-proposal of 50:
                                 Forbidden by within-passport-ceiling.
✓ clinic -> lab-c   BLOCKED   attestation.digest         digest.not-approved: attests to
                                 fb5232e359a2…, which this organization has not approved
✓ lab-a  -> clinic  ADMITTED  boundary.admitted          Permitted by clinic-aggregates.
✓ lab-b  -> clinic  DECLINED  boundary.responder         No boundary policy permits it.
✓ pharma -> clinic  ADMITTED  boundary.admitted          Permitted by clinic-aggregates.
```

## Four hosts, not five, and Laboratory C is the reason

Laboratory C is refused at `attestation.digest` by the Clinic reading its evidence,
before it is asked anything, so it opens no store for this session and its manifest
answers 404. `verify --from` was given all five hostnames and says so in its first
line. The refusal itself is in the bundle, on the Clinic's side, which is where a
refusal belongs: it is the Clinic's decision, about a digest its officer did not
approve.

That is the difference between this recording and the 2026-12-28 and 2026-12-30
ones, whose session is `s-cohort` — the opening act each node runs at start-up,
where Laboratory C files receipts of its own and the assembly draws on five hosts.

## What the report does not prove, and says so

The `!` lines are not failures. Four of them are the three pinned roots' TCB status,
revocation and registry clauses, which need Intel's collateral and the measurement
registry (`--collateral`, SUP-1268), and the Confidential Router's signer, which is
not hardware-bound and for which the requirement is waived. Eight more are about the
identity documents: a node fetches a peer's once per process lifetime, during the
opening act, so it is `s-cohort`'s bundle that records having observed them and this
one reads *"not attested by observation here"*. `verify` distinguishes not-proven
from wrong: **0 failures and 0 missing parts** is what VERIFIED means here.

## The anchor, and why it is in this repository

A bundle carries the officer **public** key its trust section was signed with, so a
pack, an officer key, a pinned root and a set of evidence bundles produced by one
party all verify against each other and prove nothing. `--trust` is what holds them
to something outside the bundle. The recording's officer keys were generated for the
recording and never committed — a signature anybody can reproduce from this
repository proves nothing — so what is published here is the packs the clouds
actually ran with, minus `credentials`. `verify` refuses a pack that still carries a
credential and names the file, which makes this directory its own check.

Run it against the default anchor — this repository's `policies/` — and the same
assembly answers `NOT VERIFIED`, one line per node reading *"its trust section is
signed by a key the trust anchor does not publish"*. That is a true statement about
the committed templates, and the reason `--trust` is not optional.
