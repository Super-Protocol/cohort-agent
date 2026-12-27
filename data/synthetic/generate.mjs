// SYNTHETIC DATA — generator for the Cohort Agent demonstration corpus (SUP-1248).
//
// Nothing here is derived from a real person, a real record or a real clinical
// dataset. The corpus is committed next to this script; re-running it must
// reproduce the committed files byte for byte, because the recording's claim is
// that the same data and the same criteria lead to the same decision
// (ADR-007 item 8).
//
//   node data/synthetic/generate.mjs [--check]
//
// `--check` regenerates into memory and compares with what is on disk, which is
// what CI asserts: a corpus edited by hand would otherwise drift away from the
// script that is supposed to explain it.
//
// What the corpus has to contain, for the storyboard to work at all:
//
//   - discharge notes the Clinic's agent can read as prose, with the diagnosis,
//     the age and the therapy line phrased differently from note to note, so
//     that extraction is a reading task and not a regular expression;
//   - exactly MATCHING_NOTES notes that satisfy Pharma's three recorded criteria,
//     so the cohort count the egress gateway rounds is a fixed number;
//   - no mention of biomarker X anywhere, in any spelling — that absence is what
//     the Clinic's agent discovers and why it decides a laboratory is needed;
//   - identifier sets for the three laboratories, pseudonymous, with a known
//     intersection with the Clinic's matching cohort (SUP-1246 runs the PSI).

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Bumped whenever the corpus changes; recorded in every dataset descriptor. */
const CORPUS_VERSION = 1;
const SEED = 1248;

const TOTAL_NOTES = 120;
/** Notes satisfying dx.primary = c50, age.band in {45-54, 55-64} and therapy.line = second. */
const MATCHING_NOTES = 47;

const HEADER = 'SYNTHETIC DATA — Cohort Agent demonstration. Not a real person, record or dataset.';

/**
 * Directories are named by the **dataset id** the organization packs declare, so that a pack's
 * `trust.boundary.datasetId` resolves to a directory of this corpus with no mapping table in
 * between: `records-mcp` joins the corpus root and the pointer and that is the whole of it
 * (SUP-1248). `pharma/` is not a dataset — it is the typed question — and nothing resolves it by
 * id.
 */
const CLINIC_DATASET = 'clinic-records';
const LAB_DATASETS = { 'lab-a': 'lab-a-assays', 'lab-b': 'lab-b-assays', 'lab-c': 'lab-c-assays' };
const DIRECTORIES = [CLINIC_DATASET, ...Object.values(LAB_DATASETS), 'pharma'];

/**
 * A 32-bit linear congruential generator. Deliberately not `Math.random`: the
 * corpus has to be a function of the seed alone, and a named weak generator is
 * easier to reason about than a seeded library.
 */
function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const pick = (random, values) => values[Math.floor(random() * values.length)];
const between = (random, low, high) => low + Math.floor(random() * (high - low + 1));

// ---------------------------------------------------------------- vocabulary

/** Age bands as the policy vocabulary spells them, with the ages they cover. */
const AGE_BANDS = [
  { id: '35-44', low: 35, high: 44 },
  { id: '45-54', low: 45, high: 54 },
  { id: '55-64', low: 55, high: 64 },
  { id: '65-74', low: 65, high: 74 },
];

const DIAGNOSES = {
  c50: {
    code: 'C50.9',
    phrases: [
      'invasive ductal carcinoma of the breast',
      'invasive carcinoma of the left breast, no special type',
      'breast carcinoma, ductal type, right upper outer quadrant',
      'invasive lobular carcinoma of the breast',
    ],
  },
  c34: {
    code: 'C34.1',
    phrases: ['adenocarcinoma of the right upper lobe', 'non-small-cell lung carcinoma, upper lobe'],
  },
  c18: {
    code: 'C18.9',
    phrases: ['adenocarcinoma of the colon', 'colonic adenocarcinoma, sigmoid'],
  },
  c61: {
    code: 'C61',
    phrases: ['acinar adenocarcinoma of the prostate'],
  },
};

/**
 * How a therapy line is written in a note. Each entry is a sentence template, and
 * the four lines are phrased in ways that do not share a common substring — the
 * point being that a reader understands "started her second course after the
 * first failed" and a keyword filter does not.
 */
const THERAPY_PHRASES = {
  first: [
    'Started on first-line endocrine therapy during this admission.',
    'This is her index presentation; initial systemic treatment begins next week.',
    'No prior systemic therapy. Treatment-naive at the time of this admission.',
  ],
  second: [
    'Second-line therapy commenced after documented progression on the initial regimen.',
    'Switched to the next regimen following failure of the first course.',
    'Progressed on her initial systemic treatment; the subsequent line was started on day 3.',
    'After the first regimen was stopped for progression, she began the following line of treatment.',
    'This admission marks the start of treatment line two.',
  ],
  third: [
    'Third-line therapy was started after two previous regimens were exhausted.',
    'Two earlier lines of systemic treatment have failed; a further regimen begins now.',
  ],
};

const SEX_BY_DIAGNOSIS = { c50: ['F', 'F', 'F', 'M'], c34: ['F', 'M'], c18: ['F', 'M'], c61: ['M'] };

const DISPOSITIONS = [
  'Discharged home in stable condition.',
  'Discharged to the care of the referring oncologist.',
  'Discharged home; district nurse to review the wound site.',
  'Discharged with an outpatient appointment in four weeks.',
];

const COMORBIDITIES = [
  'well-controlled hypertension',
  'type 2 diabetes on metformin',
  'hypothyroidism on replacement',
  'osteoarthritis of both knees',
  'a remote history of cholecystectomy',
  'no significant comorbidity',
];

// ------------------------------------------------------------------- records

/**
 * The 120 patients, as structured facts. The note text is rendered from these;
 * the facts themselves are never published to the Clinic's agent, which reads
 * the prose, and they exist here so the corpus can be checked and so the tests
 * have a ground truth to assert extraction against.
 */
function buildPatients() {
  const random = lcg(SEED);
  const patients = [];

  // The matching cohort first, then the rest; the records are shuffled
  // afterwards so the matching notes are not the first 47 files on disk.
  for (let index = 0; index < TOTAL_NOTES; index += 1) {
    const matching = index < MATCHING_NOTES;
    const diagnosis = matching ? 'c50' : pick(random, ['c50', 'c50', 'c34', 'c18', 'c61']);
    const band = matching ? pick(random, [AGE_BANDS[1], AGE_BANDS[2]]) : pick(random, AGE_BANDS);
    // A non-matching note must fail at least one criterion. Which one it fails is
    // what the dropout factor is computed from, so it is drawn deliberately
    // rather than left to whatever the diagnosis and band happened to be.
    let line;
    if (matching) {
      line = 'second';
    } else if (diagnosis === 'c50' && (band.id === '45-54' || band.id === '55-64')) {
      line = pick(random, ['first', 'first', 'third']);
    } else {
      line = pick(random, ['first', 'second', 'third']);
    }

    patients.push({
      index,
      diagnosis,
      diagnosisPhrase: pick(random, DIAGNOSES[diagnosis].phrases),
      code: DIAGNOSES[diagnosis].code,
      age: between(random, band.low, band.high),
      band: band.id,
      line,
      linePhrase: pick(random, THERAPY_PHRASES[line]),
      sex: pick(random, SEX_BY_DIAGNOSIS[diagnosis]),
      ecog: between(random, 0, 2),
      comorbidity: pick(random, COMORBIDITIES),
      disposition: pick(random, DISPOSITIONS),
      admittedDay: between(random, 1, 330),
      stayDays: between(random, 2, 9),
    });
  }

  // Fisher-Yates with the same generator: a deterministic shuffle.
  for (let i = patients.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [patients[i], patients[j]] = [patients[j], patients[i]];
  }

  return patients.map((patient, position) => ({
    ...patient,
    ref: `CLN-${String(position + 1).padStart(4, '0')}`,
  }));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Day-of-year to a 2026 date, so a note reads like a note and carries no real calendar. */
function dateOf(dayOfYear) {
  const date = new Date(Date.UTC(2026, 0, dayOfYear));
  return `${String(date.getUTCDate()).padStart(2, '0')} ${MONTHS[date.getUTCMonth()]} 2026`;
}

function renderNote(patient) {
  const pronoun = patient.sex === 'F' ? 'She' : 'He';
  const possessive = patient.sex === 'F' ? 'her' : 'his';
  return [
    HEADER,
    '',
    'DISCHARGE SUMMARY',
    `Record          ${patient.ref}`,
    `Admitted        ${dateOf(patient.admittedDay)}`,
    `Discharged      ${dateOf(patient.admittedDay + patient.stayDays)}`,
    `Age / sex       ${patient.age} / ${patient.sex}`,
    '',
    'DIAGNOSIS',
    `  Histology confirms ${patient.diagnosisPhrase}. Coded ${patient.code} at this`,
    '  admission; the coding was reviewed with the clinical coder on discharge.',
    '',
    'HISTORY',
    `  ${patient.age}-year-old patient with a background of ${patient.comorbidity}.`,
    `  ${pronoun} was admitted for review of ${possessive} systemic treatment and for`,
    '  management of treatment-related symptoms.',
    '',
    'TREATMENT DURING THIS ADMISSION',
    `  ${patient.linePhrase}`,
    `  Performance status ECOG ${patient.ecog} on the day of discharge.`,
    '',
    'INVESTIGATIONS',
    '  Full blood count, renal and liver profiles within the expected range for',
    '  treatment. Imaging reviewed at the multidisciplinary meeting. No specialist',
    '  receptor assays were requested or reported during this admission.',
    '',
    'DISPOSITION',
    `  ${patient.disposition}`,
    '',
  ].join('\n');
}

/**
 * The pseudonymous identifier a laboratory would hold for the same patient.
 *
 * It is the one value a note and a laboratory's set have in common, and it is a
 * hash so that neither side's file carries the other's local reference. The
 * domain separator keeps these identifiers useless anywhere but this demo.
 */
function pseudonym(ref) {
  return `spid:${createHash('sha256').update(`cohort-agent-demo:${ref}`).digest('hex').slice(0, 24)}`;
}

// ------------------------------------------------------------------ rendering

function clinicFiles(patients) {
  const files = new Map();

  for (const patient of patients) {
    files.set(join(CLINIC_DATASET, 'notes', `${patient.ref}.txt`), renderNote(patient));
  }

  files.set(
    join(CLINIC_DATASET, 'dataset.json'),
    `${JSON.stringify(
      {
        'SYNTHETIC DATA': HEADER,
        datasetId: CLINIC_DATASET,
        synthetic: true,
        organization: 'clinic',
        corpusVersion: CORPUS_VERSION,
        generator: { script: 'data/synthetic/generate.mjs', seed: SEED },
        noteCount: patients.length,
        notesDirectory: 'notes',
        // Deliberately no statement about which attribute classes these notes
        // cover. Whether biomarker X is in the records is the thing the Clinic's
        // agent is supposed to find out by reading them (architecture 5.3); a
        // descriptor that answered it would make the scene a lookup.
      },
      null,
      2,
    )}\n`,
  );

  return files;
}

/**
 * A laboratory's identifier set.
 *
 * `overlap` identifiers are drawn from the Clinic's matching cohort and the rest
 * are the laboratory's own patients, so the intersection size is a known number
 * the PSI run can be checked against (SUP-1246).
 */
function labFile(lab, patients, { size, overlap, seed }) {
  const random = lcg(seed);
  const matching = patients.filter(isMatching).map((patient) => patient.ref);
  const shared = [];
  const pool = [...matching];
  for (let index = 0; index < overlap && pool.length > 0; index += 1) {
    shared.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
  }

  const identifiers = shared.map(pseudonym);
  for (let index = identifiers.length; index < size; index += 1) {
    identifiers.push(pseudonym(`${lab}-own-${index}-${Math.floor(random() * 1e9)}`));
  }
  identifiers.sort();

  return [
    `# ${HEADER}`,
    `# Laboratory ${lab}: pseudonymous identifiers of patients for whom biomarker X`,
    '# has been assayed. One identifier per line; no clinical value is carried here.',
    `# Generated by data/synthetic/generate.mjs (seed ${seed}, corpus version ${CORPUS_VERSION}).`,
    `# Identifiers: ${identifiers.length}. Shared with the Clinic's matching cohort: ${shared.length}.`,
    ...identifiers,
    '',
  ].join('\n');
}

const isMatching = (patient) =>
  patient.diagnosis === 'c50' && (patient.band === '45-54' || patient.band === '55-64') && patient.line === 'second';

function pharmaFile() {
  return `${JSON.stringify(
    {
      'SYNTHETIC DATA': HEADER,
      studyId: 'sp-demo-01',
      purpose: 'cohort-feasibility',
      // The dataset the question is about: the Clinic's, named as its Cedar entity names it,
      // and the organization that holds it, by the name Pharma's pack knows it under.
      datasetId: 'clinic-records',
      peerOrganizations: ['clinic'],
      // Pharma's brief is already typed: the criteria it puts to the Clinic are
      // drawn from the closed policy vocabulary, so nothing on this side has to
      // be read out of prose (docs/local-agent.md, "Why only one side reasons").
      criteria: [
        { id: 'dx.primary', op: 'eq', value: 'c50' },
        { id: 'age.band', op: 'in', value: ['45-54', '55-64'] },
        { id: 'therapy.line', op: 'eq', value: 'second' },
      ],
      attributeClasses: ['dx.c50', 'age.band', 'biomarker.x.presence'],
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
    },
    null,
    2,
  )}\n`;
}

// ----------------------------------------------------------------------- main

function build() {
  const patients = buildPatients();
  const matching = patients.filter(isMatching);
  if (matching.length !== MATCHING_NOTES) {
    throw new Error(`the corpus must hold exactly ${MATCHING_NOTES} matching notes, it holds ${matching.length}`);
  }

  const files = clinicFiles(patients);
  files.set(
    join(LAB_DATASETS['lab-a'], 'identifiers.txt'),
    labFile('lab-a', patients, { size: 900, overlap: 31, seed: SEED + 1 }),
  );
  files.set(
    join(LAB_DATASETS['lab-b'], 'identifiers.txt'),
    labFile('lab-b', patients, { size: 640, overlap: 12, seed: SEED + 2 }),
  );
  files.set(
    join(LAB_DATASETS['lab-c'], 'identifiers.txt'),
    labFile('lab-c', patients, { size: 720, overlap: 19, seed: SEED + 3 }),
  );
  files.set(join('pharma', 'study-brief.json'), pharmaFile());
  return files;
}

function onDisk() {
  const found = new Map();
  for (const directory of DIRECTORIES) {
    const root = join(HERE, directory);
    let entries;
    try {
      entries = readdirSync(root, { recursive: true, withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const absolute = join(entry.parentPath ?? entry.path, entry.name);
      found.set(relative(HERE, absolute), readFileSync(absolute, 'utf8'));
    }
  }
  return found;
}

function check(files) {
  const existing = onDisk();
  const problems = [];
  for (const [path, content] of files) {
    const actual = existing.get(path);
    if (actual === undefined) problems.push(`${path}: generated and missing on disk`);
    else if (actual !== content) problems.push(`${path}: on disk differs from what the generator produces`);
  }
  for (const path of existing.keys()) {
    if (!files.has(path)) problems.push(`${path}: on disk and not produced by the generator`);
  }
  return problems;
}

function write(files) {
  for (const directory of DIRECTORIES) {
    rmSync(join(HERE, directory), { recursive: true, force: true });
  }
  for (const [path, content] of files) {
    const absolute = join(HERE, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, 'utf8');
  }
}

const files = build();

if (process.argv.includes('--check')) {
  const problems = check(files);
  if (problems.length > 0) {
    process.stderr.write(
      `the committed corpus is not what generate.mjs produces:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`data/synthetic: ${files.size} files match the generator\n`);
} else {
  write(files);
  process.stdout.write(`data/synthetic: wrote ${files.size} files\n`);
}
