import { sha256OfText } from '@cohort-agent/peer-attestation';

import type { ModelCompletion, ModelEndpointFacts, ModelPort } from '../model/model.port.js';

/**
 * A deterministic stand-in for the Confidential Router.
 *
 * It is a stand-in for the **model**, not for the agent: planning, probing,
 * narrowing, reading, counting and deciding are the real `ClinicAgentService` in
 * every suite that uses this, and the real `records-mcp` answers the tool calls
 * over the real MCP transport. What this replaces is the one step whose output a
 * test cannot predict — the reading of prose — and it replaces it with reading
 * rules written against the phrasings `data/synthetic/generate.mjs` produces.
 *
 * It is therefore *not* evidence that a language model extracts these notes
 * correctly. That is what a run against the live Router shows
 * (`router-model.spec.ts` and the stand run), and it is why the agent treats
 * every completion as untrusted: a value outside a criterion's vocabulary is
 * dropped, a finding about a note that was not in the batch is dropped, and an
 * answer that does not parse makes the whole batch refused.
 */
export class DeterministicModel implements ModelPort {
  /** Every prompt this model was given, so a suite can assert what the agent asked. */
  readonly prompts: Array<{ system: string; user: string }> = [];

  constructor(
    private readonly facts: ModelEndpointFacts = {
      host: 'router.test',
      model: 'deterministic/stand-in',
      evidenceDigest: 'f'.repeat(64),
      signerHardwareBound: false,
    },
  ) {}

  async endpoint(): Promise<ModelEndpointFacts> {
    return this.facts;
  }

  async complete(request: { system: string; user: string }): Promise<ModelCompletion> {
    this.prompts.push(request);
    const text = request.system.startsWith('You plan how') ? plan(request.user) : extract(request.user);
    return {
      text,
      promptHash: await sha256OfText(`${request.system}\n${request.user}`),
      completionHash: await sha256OfText(text),
    };
  }
}

/**
 * A plan of the shape `PLANNING_SYSTEM_PROMPT` asks for.
 *
 * The narrowing terms are deliberately wide — `carcinoma` is in every note of
 * this corpus — because a feasibility count over a subset of the records is a
 * count that is quietly short, and the assessment reports
 * `notesRead` against `notesConsidered` so a narrow plan shows up rather than
 * passing as an answer.
 */
function plan(user: string): string {
  // The headings the planning prompt prints. Parsed rather than assumed, so a change to the
  // prompt that this stand-in has not followed shows up as a rejected plan instead of as a
  // coincidence (SUP-1278 changed both).
  const attributeClasses = linesAfter(user, 'Attribute class ids — the keys of "probeTerms":').map((line) =>
    line.replace(/^-\s*/, ''),
  );
  const criterionIds = linesAfter(user, 'Criterion ids — the keys of "narrowingTerms", with what each asks for:').map(
    (line) => line.replace(/^-\s*/, '').split(' ')[0] ?? '',
  );

  const probeTerms: Record<string, string[]> = {
    'dx.c50': ['c50', 'carcinoma of the breast'],
    'age.band': ['age / sex'],
    'biomarker.x.presence': ['biomarker x', 'biomarker-x', 'receptor assay', 'assay result'],
  };
  const narrowingTerms: Record<string, string[]> = {
    'dx.primary': ['carcinoma', 'coded c'],
    'age.band': ['age / sex'],
    'therapy.line': ['line', 'regimen', 'treatment-naive'],
  };

  return `${JSON.stringify({
    probeTerms: Object.fromEntries(
      attributeClasses.map((attributeClass) => [attributeClass, probeTerms[attributeClass] ?? [attributeClass]]),
    ),
    narrowingTerms: Object.fromEntries(
      criterionIds.map((criterionId) => [criterionId, narrowingTerms[criterionId] ?? [criterionId]]),
    ),
  })}\n`;
}

const DIAGNOSIS_CODES: ReadonlyArray<[RegExp, string]> = [
  [/coded c50\./i, 'c50'],
  [/coded c34\./i, 'c34'],
  [/coded c18\./i, 'c18'],
  [/coded c61\b/i, 'c61'],
];

/**
 * The therapy line, by phrase.
 *
 * Checked in this order because the phrasings overlap on words and not on
 * meaning: "switched to the next regimen following failure of the first course"
 * is a second line and mentions the first.
 */
const THERAPY_LINES: ReadonlyArray<[RegExp, string]> = [
  [/third-line therapy/i, 'third'],
  [/two earlier lines/i, 'third'],
  [/second-line therapy commenced/i, 'second'],
  [/next regimen following failure/i, 'second'],
  [/subsequent line was started/i, 'second'],
  [/following line of treatment/i, 'second'],
  [/start of treatment line two/i, 'second'],
  [/first-line endocrine therapy/i, 'first'],
  [/index presentation/i, 'first'],
  [/treatment-naive/i, 'first'],
];

function extract(user: string): string {
  // The lines the extraction prompt states the permitted ids on. Reading the authoritative line
  // rather than a heading means this stand-in answers with ids the agent asked for, which is what
  // the conformance check now requires of a real model too (SUP-1278).
  const attributeClasses = idsOn(user, 'attributeClassesPresent must have exactly these keys');
  const criterionIds = idsOn(user, 'criterionId must be exactly one of');
  const facts = idsOn(user, 'fact must be exactly one of');

  const findings = notesIn(user).map(({ noteId, text }) => {
    // Only the criteria the agent asked for. `age.band` is not among them any more — a band is a
    // bucketing of the age this note states, and the node derives it (SUP-1280), so this
    // stand-in reports the number exactly as a model that read the note would.
    const readings: Record<string, string | null> = {
      'dx.primary': firstMatch(DIAGNOSIS_CODES, text),
      'therapy.line': firstMatch(THERAPY_LINES, text),
    };
    const values = criterionIds.map((criterionId) => ({
      criterionId,
      value: readings[criterionId] ?? null,
    }));
    const stated: Record<string, number | null> = { age: ageOf(text) };
    const reported = facts.map((fact) => ({ fact, value: stated[fact] ?? null }));

    // One key per requested class, always: a list the model writes out is a list it composes, and
    // against the live Router that produced ids of its own making (SUP-1280). `biomarker.x.presence`
    // is true in no branch here because it is in no note — the corpus never mentions it, and that
    // is the fact the Clinic's agent is meant to discover.
    const present = Object.fromEntries(
      attributeClasses.map((attributeClass) => [
        attributeClass,
        (attributeClass === 'dx.c50' && firstMatch(DIAGNOSIS_CODES, text) === 'c50') ||
          (attributeClass === 'age.band' && ageOf(text) !== null),
      ]),
    );

    return { noteId, values, facts: reported, attributeClassesPresent: present };
  });

  return `${JSON.stringify({ findings })}\n`;
}

/** The ids of one `<field> must be exactly one of: a, b` line. */
function idsOn(user: string, field: string): string[] {
  const line = new RegExp(`^${field}: (.*)$`, 'm').exec(user)?.[1] ?? '';
  return line
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '' && !id.startsWith('('));
}

function notesIn(user: string): Array<{ noteId: string; text: string }> {
  const notes: Array<{ noteId: string; text: string }> = [];
  const pattern = /^=== ([A-Z]{2,8}-\d{4,8}) ===$/gm;
  const marks: Array<{ noteId: string; start: number; headerEnd: number }> = [];
  for (let match = pattern.exec(user); match !== null; match = pattern.exec(user)) {
    marks.push({ noteId: match[1] ?? '', start: match.index, headerEnd: match.index + match[0].length });
  }
  for (const [index, mark] of marks.entries()) {
    const end = marks[index + 1]?.start ?? user.length;
    notes.push({ noteId: mark.noteId, text: user.slice(mark.headerEnd, end) });
  }
  return notes;
}

function firstMatch(table: ReadonlyArray<[RegExp, string]>, text: string): string | null {
  for (const [pattern, value] of table) if (pattern.test(text)) return value;
  return null;
}

/** The age the note states, as a number and not as a band: the bucketing is the node's. */
function ageOf(text: string): number | null {
  const age = Number(/Age \/ sex\s+(\d+)/.exec(text)?.[1] ?? Number.NaN);
  return Number.isFinite(age) ? age : null;
}

function linesAfter(text: string, heading: string): string[] {
  const start = text.indexOf(heading);
  if (start < 0) return [];
  const lines: string[] = [];
  for (const line of text.slice(start + heading.length).split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      if (lines.length > 0) break;
      continue;
    }
    if (!trimmed.startsWith('-')) break;
    lines.push(trimmed);
  }
  return lines;
}

/** A model that answers whatever it is told to, for the refusal paths. */
export class ScriptedModel implements ModelPort {
  #answers: string[];

  constructor(answers: readonly string[]) {
    this.#answers = [...answers];
  }

  async endpoint(): Promise<ModelEndpointFacts> {
    return { host: 'router.test', model: 'scripted', evidenceDigest: 'f'.repeat(64), signerHardwareBound: false };
  }

  async complete(): Promise<ModelCompletion> {
    const text = this.#answers.shift() ?? '{}';
    return { text, promptHash: await sha256OfText(text), completionHash: await sha256OfText(text) };
  }
}
