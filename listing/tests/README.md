# Chart tests

`run.sh` is what the marketplace catalog's `charts/tests/run.sh` would run on a
mirror PR, run in this repository first so a listing error cannot have its debut
in somebody else's repository (ADR-007 item 5). It does three things:

1. `helm lint` every case;
2. renders every case and diffs it against the golden of the same name;
3. asserts the invariants the listing depends on and a render can break
   silently — images pinned by digest, the two evidence exclusions, no route to
   the node's internal surface, one replica, and the one that matters most:
   **two organizations render byte-identical manifests** once the hostname is
   masked and the Secrets are dropped.

```bash
listing/tests/run.sh            # lint + render + diff + invariants
UPDATE=1 listing/tests/run.sh   # rewrite the goldens after an intended change
```

The goldens were taken with **Helm v3.19.0**, which is the version
`listing-check.yml` installs. A different minor can format a render differently;
if `run.sh` reports a diff that is only formatting, check your Helm version
before rewriting a golden.

The packs under `cases/` are **fixtures**: `trustSignature` and the policy files
say `FIXTURE` out loud, because nothing here verifies a signature — the chart
only has to carry those bytes to the right file. The pack that a node actually
accepts is built by `tools/make-pack.mjs` and signed by a privacy officer.

`documents.py` filters a multi-document render by `kind`. It parses no YAML on
purpose: this job installs Helm and nothing else, and splitting on the document
separator is all the text checks need.
