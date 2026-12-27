# Policy sets

One directory per organization, each the policy set that the organization's
privacy officer signs and that ships inside the organization pack (Kubernetes
Secret) — never inside the image, and therefore never inside the Deployment
Evidence digest (ADR-003 item 7).

A policy set is:

```
policies/<org>/
  schema.cedarschema   the Cohort namespace, identical in every set
  *.cedar              the policies, each with an @id("...") annotation
  entities.json        organization, datasets, attribute classes, approved peers
  policy-set.json      version, author, approvedBy, approvedAt, cedarLangVersion,
                       every file with its sha256, and the meaningHash
  policy-set.sig       JWS (ES256) by the privacy officer over JCS(policy-set.json)
```

Two hashes with different jobs: the officer signs the **file manifest**, because
a human should sign what they read; the value that travels in handshakes,
passports and receipts is the **meaning hash** over Cedar's own AST, the schema
and the Cedar language version, so formatting and line endings do not move it
and a change in meaning always does (architecture 4.5).

The officer keys used here are demo keys for the recording. A real
organizational PKI for officer signatures is out of scope (ADR-008).
