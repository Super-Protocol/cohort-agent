# `@cohort-agent/passport`

The agent passport (ADR-005, architecture section 6): SPIFFE workload identities, task-bound
tokens, and delegation whose scope can only narrow. **Compatible with the IETF WIMSE draft.**

When the Clinic's agent brings a laboratory into Pharma's request, the laboratory must not end up
holding more than that request carried. Scope only narrows along the chain, and the chain is
verifiable afterwards from the receipts.

## What is in here

| Module | What it is |
|---|---|
| `spiffe` | The two forms of the identity scheme: the **stable** id `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>`, which is the Cedar principal and is derivable from an organization pack, and the **workload SVID**, which appends the per-process `/<instance>`. |
| `scope` | `narrowingViolations` — the one place that says which way each bound may move — plus the canonical form a scope is hashed in and `requestViolations`, which ties an exchange request to the passport presented with it. |
| `issue` | `issueRootPassport` for a node's own originating request (depth 0, no `act`) and `issueDelegatedPassport` for a child, which refuses to sign a widening before anything leaves the process. |
| `verify` | `verifyPassportChain`: every link's signature against the key of the issuer **the verifier resolved for itself**, then the claims, then the adjacency rules that make a chain a chain, then the leaf's binding to this node, this request and the key that proved possession. |
| `receipts` | The attributes of `passport.issue` and `passport.verify` — identifiers and hashes, never a token. |

## The claims

ES256, `typ: cohort-passport+jwt`, `exp` at most 15 minutes out:

```jsonc
{
  "iss": "spiffe://clinic…/cohort-agent/node/7f3a0b1c2d3e/i-01",  // who signed this link
  "sub": "spiffe://pharma…/cohort-agent/node/7f3a0b1c2d3e/i-01",  // whose request the task is
  "aud": "spiffe://lab-a…/cohort-agent/node/7f3a0b1c2d3e/i-07",   // and nobody else
  "cnf": { "jkt": "…" },                                          // holder-of-key (RFC 7800)
  "act": { "sub": "spiffe://clinic…/i-01" },                      // RFC 8693 actor
  "task": { "id": "…", "purpose": "cohort-feasibility", "depth": 1, "parentJti": "…" },
  "scope": { "attributeClasses": […], "outputKinds": […], "kMin": 10, "kMax": 20,
             "roundingWidthMin": 20, "notAfter": "…" },
  "policy": { "hash": "sha256/…", "signer": "clinic-officer" },
  "exchange": { "hash": "sha256/…" }
}
```

`scope.kMin` and `scope.kMax` are what `passportKMin` and `passportKMax` carry into the Cedar
context, so the floor and the ceiling are enforced by policy on both sides
(`within-passport-floor`, `within-passport-ceiling`) and replayable by `verify`. Until the chain
has been checked against those numbers they are a claim the requester made about itself — which
is why `apps/node` verifies the chain **before** the engine runs.

## The rules a receiver applies

1. Each link is signed by the identity key published by the deployment its `iss` names — the
   caller's document for the last link, and for any issuer this node never talked to, a document
   fetched and attested over a pinned channel at verification time. *Consequence: every lab's
   organization pack pins Pharma's cloud root and approved digest, or the root link is
   unverifiable and the chain is refused.*
2. `child.iss === parent.aud` — the parent named who may delegate it, so the chain cannot be
   extended in the middle by anyone else.
3. `depth = parent.depth + 1 ≤ 2`, same task, same `sub`, `exp` no later than the parent's.
4. Sets lose members only; `kMin` and `roundingWidthMin` rise only; `kMax` and `notAfter` fall
   only.
5. The last link is addressed to this node, bound to this exchange request, and bound to the key
   that signed the `HandshakeProve`.

Every refusal is **BLOCKED** with a `passport.verify` receipt naming the step and the rule. It is
never DECLINED: a forged or widened passport is a caller this node will not serve, and only a
genuine Deny from Cedar is a privacy decision (ADR-003 item 4).

## What is deliberately not in here

- **No SPIRE.** A SPIRE agent cannot attest a tenant Pod on this platform and a SPIRE server
  inside the Pod would attest nothing. The issuer is the node itself, with the key generated
  inside the workload at start and bound to the deployment's evidence (ADR-001 item 3). The
  wording is "SPIFFE identity", never "SPIRE".
- **No SVID documents.** Nothing on the wire consumes an X509-SVID or a bare JWT-SVID here: the
  channel is the platform's pinned TLS and the identity document already publishes the SPIFFE ID
  with the keys. Issuing a format with no reader would be decoration — see the implementation
  note in ADR-005.
- **No "implements WIMSE".** The Workload Identity Token of `draft-ietf-wimse-workload-creds-02`
  is a key-bound JWS-signed JWT whose subject is a SPIFFE ID, and so is a passport; but WIMSE has
  no delegation chain, and its token comes from an identity server where here the attested
  workload issues its own.
