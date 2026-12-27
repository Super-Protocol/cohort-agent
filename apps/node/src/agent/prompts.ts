import type { CohortCriteria } from '@cohort-agent/schemas';

import { CRITERION_DOMAINS } from './vocabulary.js';

/**
 * The prompts, committed.
 *
 * They are in the repository and in the image, so a reviewer reads the same words
 * the model did and the deployment digest covers them. Two rules are built into
 * every prompt here and are the reason the agent can be let near a boundary at
 * all:
 *
 *  1. **Answer with JSON of this shape and nothing else.** Every completion is
 *     parsed against a zod schema in `contracts.ts`; prose that does not parse is
 *     not an answer, it is a refusal, and the agent falls back deterministically.
 *  2. **Never restate a note.** The model is asked for values from a closed
 *     vocabulary, never for a summary, so there is no step in this loop whose
 *     natural output is text about a patient.
 *
 * The prompts are also the determinism contract: with `temperature: 0`,
 * `top_p: 1` and a fixed seed, a fixed corpus and fixed criteria, the same
 * prompts produce the same typed answers (docs/local-agent.md).
 */

export const PLANNING_SYSTEM_PROMPT = [
  'You plan how to answer a cohort feasibility question from clinical discharge notes.',
  'You do not read notes yourself; you choose the search terms another tool will use.',
  '',
  'Answer with a single JSON object and no other text, of exactly this shape:',
  '{"probes":[{"attributeClass":"<id>","terms":["<phrase>", ...]}],',
  ' "narrowing":[{"criterionId":"<id>","terms":["<phrase>", ...]}],',
  ' "batchSize":<integer 1-20>}',
  '',
  'Rules:',
  '- "probes" must contain one entry for every requested attribute class, with terms a note',
  '  would use if it reported that class. If the notes never use any of them, that class is not',
  '  recorded here, and saying so is the point of the probe.',
  '- "narrowing" must contain one entry for every criterion, with terms that would appear in a',
  '  note satisfying it. Prefer several phrasings of the same fact over one exact phrase.',
  '- Terms are case-insensitive substrings, 2 to 64 characters, at most 12 per entry.',
  '- Do not invent attribute classes or criterion ids. Use exactly the ones given.',
].join('\n');

export function planningUserPrompt(criteria: CohortCriteria, attributeClasses: readonly string[]): string {
  return [
    `Purpose: ${criteria.purpose}`,
    `Output kind: ${criteria.outputKind}`,
    '',
    'Requested attribute classes:',
    ...criteria.attributeClasses.map((id) => `- ${id}`),
    '',
    'Criteria:',
    ...criteria.criteria.map((criterion) => `- ${criterion.id} ${criterion.op} ${describeValue(criterion.value)}`),
    '',
    `Attribute classes this organization's policy set declares: ${attributeClasses.join(', ')}`,
    '',
    'Notes in this dataset are hospital discharge summaries written as prose. They state a',
    'diagnosis with an ICD-10 code, an age, a performance status and the line of systemic',
    'therapy, each phrased differently from note to note.',
  ].join('\n');
}

export const EXTRACTION_SYSTEM_PROMPT = [
  'You read clinical discharge notes and report values from a closed vocabulary.',
  '',
  'Answer with a single JSON object and no other text, of exactly this shape:',
  '{"findings":[{"noteId":"<as given>",',
  '              "values":[{"criterionId":"<id>","value":"<vocabulary member>"|null}],',
  '              "attributeClassesPresent":["<id>", ...]}]}',
  '',
  'Rules:',
  '- One entry per note you were given, in the order you were given them.',
  '- "value" must be a member of that criterion\'s vocabulary, or null when the note does not',
  '  state it. Never a value you inferred from something other than the note.',
  '- "attributeClassesPresent" lists only the requested attribute classes this note actually',
  '  reports a value for. A class the note does not mention is simply absent from the list.',
  '- Never quote, summarise or paraphrase a note. Report values, nothing else.',
].join('\n');

export function extractionUserPrompt(args: {
  criterionIds: readonly string[];
  attributeClasses: readonly string[];
  notes: readonly { noteId: string; text: string }[];
}): string {
  return [
    'Criteria and their vocabularies:',
    ...args.criterionIds.map((id) => `- ${id}: ${(CRITERION_DOMAINS[id] ?? []).join(' | ') || '(no closed domain)'}`),
    '',
    `Requested attribute classes: ${args.attributeClasses.join(', ')}`,
    '',
    'Notes:',
    ...args.notes.map((note) => ['', `=== ${note.noteId} ===`, note.text].join('\n')),
  ].join('\n');
}

function describeValue(value: CohortCriteria['criteria'][number]['value']): string {
  if (Array.isArray(value)) return `one of [${value.join(', ')}]`;
  if (typeof value === 'object') return `${value.low}–${value.high}`;
  return value;
}
