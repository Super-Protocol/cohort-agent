# SYNTHETIC DATA

Every file in this directory is synthetic. No file here is derived from a real
person, a real record or a real clinical dataset, and nothing here may be used
for anything but the demonstration.

Each data file starts with a `SYNTHETIC DATA` header, every dataset declares
`synthetic: true` in its Cedar entity, and the dashboard shows the marker
(ADR-007 item 8).

## What is here

| Path | What it is |
|---|---|
| `generate.mjs` | The generator. The corpus below is a pure function of its seed. |
| `clinic/dataset.json` | The Clinic's dataset descriptor: id, note count, generator provenance. |
| `clinic/notes/CLN-####.txt` | 120 discharge summaries as prose, one file per patient. |
| `lab-a/identifiers.txt` | 900 pseudonymous identifiers of patients a laboratory has assayed biomarker X for. |
| `lab-b/identifiers.txt` | 640 identifiers, a smaller overlap with the Clinic's cohort. |
| `lab-c/identifiers.txt` | 720 identifiers. Lab C's data is honest; what differs about Lab C is the listing version it runs (ADR-007 item 7). |
| `pharma/study-brief.json` | Pharma's typed study brief — the criteria it puts to the Clinic. |

## What the corpus is built to contain

- **A diagnosis, an age and a therapy line in every note, phrased differently
  from note to note.** "Second-line therapy commenced after documented
  progression" and "after the first regimen was stopped for progression, she
  began the following line of treatment" are the same fact; reading them as the
  same fact is the extraction task, and it is why a model is in the loop at all.
- **Exactly 47 notes that satisfy Pharma's three recorded criteria**
  (`dx.primary = c50`, `age.band ∈ {45-54, 55-64}`, `therapy.line = second`).
  The funnel is 120 → 79 → 63 → 47, so the criterion that drops the most is the
  therapy line, and the `dropoutFactor` the Clinic reports is about that
  criterion. 47 with `k = 10` and a rounding width of 20 is the `40–60` the
  storyboard shows.
- **No mention of biomarker X, in any spelling.** The Clinic does not run that
  assay, so nothing in the notes reports it. That absence is what the Clinic's
  agent discovers, and it is the reason it decides a laboratory is needed
  (architecture 5.3). `clinic/dataset.json` deliberately says nothing about which
  attribute classes the notes cover: a descriptor that answered it would turn the
  scene into a lookup.
- **One pseudonymous identifier per patient, shared with the laboratories.**
  `spid:<24 hex>` over a domain-separated hash of the Clinic's local reference,
  so neither side's file carries the other's identifiers. Known intersections
  with the Clinic's matching cohort: Lab A 31, Lab B 12, Lab C 19 — the number a
  PSI run is checked against (SUP-1246).

## Regenerating

```sh
node data/synthetic/generate.mjs          # rewrite the corpus
node data/synthetic/generate.mjs --check  # what CI runs
```

`--check` fails when the committed corpus is not what the generator produces. A
corpus edited by hand would otherwise drift away from the script that is supposed
to explain it, and the recording's claim — same data, same criteria, same
decision — rests on that script.
