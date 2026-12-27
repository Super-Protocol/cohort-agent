import type { CohortCriteria } from '@cohort-agent/schemas';

import { bandsOf, domainOf } from './vocabulary.js';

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
 * A third rule was added in SUP-1278, after the live Router answered every
 * `criterionId` with an **attribute class** id and the cohort came out 0 with
 * nothing refused:
 *
 *  3. **Every id this application hands the model belongs to exactly one list,
 *     and the prompt says which list and quotes the id.** A run sends two lists
 *     of lower-case dotted tokens — the criterion ids and the requested attribute
 *     classes — and on the committed brief they even share a member (`age.band`),
 *     which is what made them look interchangeable. So each list now says where
 *     its ids may appear, each id is quoted so it cannot be read as part of the
 *     line it sits on, and `ClinicAgentService` refuses a finding that uses an id
 *     from the wrong list rather than dropping the value and counting the note as
 *     a non-match.
 *
 * The prompts are also the determinism contract: with `temperature: 0`,
 * `top_p: 1` and a fixed seed, a fixed corpus and fixed criteria, the same
 * prompts produce the same typed answers (docs/local-agent.md).
 */

export const PLANNING_SYSTEM_PROMPT = [
  'You plan how to answer a cohort feasibility question from clinical discharge notes.',
  'You do not read notes yourself; you choose the search terms another tool will use.',
  '',
  'Answer with a single JSON object and no other text.',
  '',
  'The skeleton below carries every id this request is about, each one already in the place it',
  'belongs: an attribute class under "attributeClass" in "probes", a criterion id under',
  '"criterionId" in "narrowing". The two are separate lists of ids and are not interchangeable;',
  'they may even share a member, which does not make them one list.',
  '',
  'So: copy the skeleton and change nothing in it but the empty "terms" arrays and "batchSize".',
  'Do not add an entry, do not remove one, do not reorder them, and do not rewrite an id.',
  '',
  'Rules for what you do fill in:',
  '- The terms of a "probes" entry are what a note would say if it reported that attribute class.',
  '  If the notes never use any of them, that class is not recorded in this dataset, and finding',
  '  that out is the point of the probe.',
  '- The terms of a "narrowing" entry are what would appear in a note satisfying that criterion.',
  '  Prefer several phrasings of the same fact over one exact phrase.',
  '- Terms are case-insensitive substrings, 2 to 64 characters, at most 12 per entry.',
  '- "batchSize" is how many notes to read per extraction call, an integer from 1 to 20.',
].join('\n');

export function planningUserPrompt(criteria: CohortCriteria, attributeClasses: readonly string[]): string {
  return [
    `Purpose: ${criteria.purpose}`,
    `Output kind: ${criteria.outputKind}`,
    '',
    'What each criterion is satisfied by, so you can choose its terms. This is context, not part',
    'of any id:',
    ...criteria.criteria.map(
      (criterion) => `- "${criterion.id}" is satisfied when it is ${criterion.op} ${describeValue(criterion.value)}`,
    ),
    '',
    `Attribute classes this organization's policy set declares: ${attributeClasses.join(', ')}`,
    '',
    'Notes in this dataset are hospital discharge summaries written as prose. They state a',
    'diagnosis with an ICD-10 code, an age, a performance status and the line of systemic',
    'therapy, each phrased differently from note to note.',
    '',
    'The skeleton to fill in:',
    planSkeleton(criteria),
  ].join('\n');
}

/**
 * The plan's shape with this request's ids already in place, for the model to fill in.
 *
 * A list of ids and a shape described separately is what SUP-1278 found the Router conflating: it
 * answered one list's ids in the other list's field, and a plan naming an id nobody asked for is
 * refused by `coversRequest`, so every live run fell back to the deterministic plan. An id the
 * model never has to place cannot be misplaced — what is left for it to decide is the terms, which
 * is the part of a plan a model is actually for.
 */
function planSkeleton(criteria: CohortCriteria): string {
  return JSON.stringify(
    {
      probes: criteria.attributeClasses.map((attributeClass) => ({ attributeClass, terms: [] as string[] })),
      narrowing: criteria.criteria.map((criterion) => ({ criterionId: criterion.id, terms: [] as string[] })),
      batchSize: 10,
    },
    null,
    1,
  );
}

export const EXTRACTION_SYSTEM_PROMPT = [
  'You read clinical discharge notes and report values from a closed vocabulary.',
  '',
  'Answer with a single JSON object and no other text, of exactly this shape:',
  '{"findings":[{"noteId":"<as given>",',
  '              "values":[{"criterionId":"<a criterion id>","value":"<vocabulary member>"|null}],',
  '              "attributeClassesPresent":["<an attribute class>", ...]}]}',
  '',
  'You are given two separate lists of ids, and they are not interchangeable:',
  '- the CRITERION IDS, which are the only ids "criterionId" may take;',
  '- the ATTRIBUTE CLASSES, which are the only ids "attributeClassesPresent" may contain.',
  'Each id is quoted in the lists below. An id is that quoted token and nothing else — never the',
  'whole line it sits on, never an id from the other list, and never one you invented. The two',
  'lists may share a member; that does not make them one list.',
  '',
  'Rules:',
  '- One entry per note you were given, in the order you were given them.',
  '- "values" must contain one entry for every criterion id and no other entry.',
  '- "value" must be a member of that criterion\'s vocabulary, or null when the note does not',
  '  state it. Never a value you inferred from something other than the note.',
  '- Where a criterion asks for the whole number the note states, report that number as a string',
  '  and stop there. Which band it falls in is not yours to work out — the number is the whole',
  '  answer, and this application puts it in its band itself.',
  '- "attributeClassesPresent" lists an attribute class only when this note itself states a value',
  '  for it. A class the note does not mention is absent from the list — do not copy the list of',
  '  attribute classes back, and do not list a class because it was asked about.',
  '- Never quote, summarise or paraphrase a note. Report values, nothing else.',
].join('\n');

export function extractionUserPrompt(args: {
  criterionIds: readonly string[];
  attributeClasses: readonly string[];
  notes: readonly { noteId: string; text: string }[];
}): string {
  return [
    'CRITERION IDS — one "values" entry each, under "criterionId", exactly as quoted,',
    'with what its "value" must be:',
    ...args.criterionIds.map((id) => `- "${id}": ${answerFor(id)}`),
    '',
    'ATTRIBUTE CLASSES — the only ids "attributeClassesPresent" may contain, exactly as quoted.',
    'These are not criterion ids and never belong in "criterionId":',
    ...args.attributeClasses.map((id) => `- "${id}"`),
    '',
    'How this dataset states these facts. Notes are hospital discharge summaries written as prose:',
    'the age is a whole number, the diagnosis carries an ICD-10 code, and the line of systemic',
    'therapy is the line the admission is about. A note describing the start of the line that',
    'followed an earlier one reports that later line, not the earlier one, and a note reporting',
    'that a number of earlier lines have failed reports the line after them — two earlier lines',
    'and a regimen beginning now is a third line.',
    '',
    'Notes:',
    ...args.notes.map((note) => ['', `=== ${note.noteId} ===`, note.text].join('\n')),
  ].join('\n');
}

/**
 * What a criterion's `value` must be: a member of its closed vocabulary, or — for a criterion
 * whose members are bands over a number — the number the note states.
 *
 * The second case is the one SUP-1278 added. Asking for `45-54` is asking the model to read 53 out
 * of a note *and* put it in a band, and the band is the part it got wrong; asking for the number
 * leaves it with only the reading, which is what it is for. `normaliseValue` does the rest, and a
 * model that names a band anyway is still answering a vocabulary member and is taken at its word.
 */
function answerFor(criterionId: string): string {
  const bands = bandsOf(criterionId);
  if (bands !== undefined) {
    return (
      `the whole number the note states, as a string (this application puts it in one of ` +
      `${bands.map((band) => band.member).join(' | ')} itself — do not do that yourself)`
    );
  }
  return (domainOf(criterionId) ?? []).join(' | ') || '(no closed domain)';
}

function describeValue(value: CohortCriteria['criteria'][number]['value']): string {
  if (Array.isArray(value)) return `one of [${value.join(', ')}]`;
  if (typeof value === 'object') return `${value.low}–${value.high}`;
  return value;
}
