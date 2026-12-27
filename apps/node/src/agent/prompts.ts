import type { CohortCriteria } from '@cohort-agent/schemas';

import { domainOf } from './vocabulary.js';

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
 *  3. **An id is copied, never composed.** Every id a completion carries is either a key the
 *     request listed or a value named in a list printed in the same message, and the prompt says
 *     which field each list belongs to. This is not decoration: against the live Confidential
 *     Router the earlier wording produced `criterionId` values taken from the *attribute class*
 *     list on every call, which made every criterion drop every note and the cohort zero
 *     (SUP-1278). The code refuses such an answer now; the prompt is what stops it arising.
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
  '{"probeTerms":{"<attribute class id>":["<phrase>", ...]},',
  ' "narrowingTerms":{"<criterion id>":["<phrase>", ...]},',
  ' "batchSize":<integer 1-20>}',
  '',
  'The ids are keys, and the request lists them. Use each list exactly once, copy each id exactly',
  'as it is given, and add no key that is not in the list it belongs to.',
  '',
  'Rules:',
  '- "probeTerms" has one key per attribute class id, with terms a note would use if it reported',
  '  that class. If the notes never use any of them, that class is not recorded here, and saying',
  '  so is the point of the probe.',
  '- "narrowingTerms" has one key per criterion id, with terms that would appear in a note',
  '  satisfying it. Prefer several phrasings of the same fact over one exact phrase.',
  '- Terms are case-insensitive substrings, 2 to 64 characters, at most 12 per key.',
].join('\n');

export function planningUserPrompt(criteria: CohortCriteria, attributeClasses: readonly string[]): string {
  return [
    `Purpose: ${criteria.purpose}`,
    `Output kind: ${criteria.outputKind}`,
    '',
    'Attribute class ids — the keys of "probeTerms":',
    ...criteria.attributeClasses.map((id) => `- ${id}`),
    '',
    'Criterion ids — the keys of "narrowingTerms", with what each asks for:',
    ...criteria.criteria.map((criterion) => `- ${criterion.id} (${criterion.op} ${describeValue(criterion.value)})`),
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
  '              "values":[{"criterionId":"<a criterion id>","value":"<a value of that criterion>"|null}],',
  '              "attributeClassesPresent":["<an attribute class id>", ...]}]}',
  '',
  'The request gives you two different lists of ids, and they are not interchangeable:',
  '- the **criterion ids** are the only ids "criterionId" may take;',
  '- the **attribute class ids** are the only ids "attributeClassesPresent" may contain.',
  'An id from one list is never valid in the other, even where the two lists share a name.',
  'A finding that uses an id from the wrong list is discarded and the note is counted as unread.',
  '',
  'Rules:',
  '- One entry per note you were given, in the order you were given them.',
  '- "values" has one entry per criterion id, in the order the criteria are listed.',
  '- "value" must be a member of that criterion\'s own value list, or null when the note does not',
  '  state it. Never a value you inferred from something other than the note.',
  '- "attributeClassesPresent" lists only the attribute classes this note actually reports a value',
  '  for. A class the note states no value for is absent from the list — including when the note',
  '  says the measurement was not done, not requested, not reported or not available. A statement',
  '  that something was not measured is not a value for it.',
  '- Never quote, summarise or paraphrase a note. Report values, nothing else.',
].join('\n');

export function extractionUserPrompt(args: {
  criterionIds: readonly string[];
  attributeClasses: readonly string[];
  notes: readonly { noteId: string; text: string }[];
}): string {
  return [
    // The permitted ids per field, before anything else and in the field's own words. Without
    // this the live Router answered `criterionId` with the attribute-class ids — the two lists sat
    // next to each other with nothing saying which belonged to which field, and `age.band` is in
    // both, which is very likely what made them look interchangeable (SUP-1278).
    `criterionId must be exactly one of: ${args.criterionIds.join(', ')}`,
    `attributeClassesPresent entries must be exactly one of: ${args.attributeClasses.join(', ')}`,
    '',
    'Criteria, with the only values each may take:',
    ...args.criterionIds.map((id) => `- ${id}: ${(domainOf(id) ?? []).join(' | ') || '(no closed domain)'}`),
    '',
    'Attribute classes to report presence for:',
    ...args.attributeClasses.map((id) => `- ${id}`),
    '',
    `Reminder: criterionId is one of ${args.criterionIds.join(', ')} and nothing else.`,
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
