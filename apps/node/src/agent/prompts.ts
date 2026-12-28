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
 *  3. **An id is copied, never composed.** Every id a completion carries is either a key the
 *     request listed or a value named in a list printed in the same message, and the prompt says
 *     which field each list belongs to. This is not decoration: against the live Confidential
 *     Router the earlier wording produced `criterionId` values taken from the *attribute class*
 *     list on every call, which made every criterion drop every note and the cohort zero
 *     (SUP-1278). The code refuses such an answer now; the prompt is what stops it arising.
 *  4. **The model is asked to read, never to compute.** Where a criterion's values are bands over
 *     a number a note states, the prompt asks for the number and `normaliseValue` derives the band.
 *     Asking for `45-54` asked the Router to read 53 out of a note *and* put 53 in a band, and the
 *     band is the part it got wrong — 53 came back as `55-64`, 42 as `45-54` and 63 as `65-74`,
 *     consistently enough to move the cohort and never the same way twice (SUP-1278, the residual
 *     error its first fix left behind and measured).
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
  ' "narrowingTerms":{"<criterion id>":["<phrase>", ...]}}',
  '',
  'The ids are keys, and the request lists them. Use each list exactly once, copy each id exactly',
  'as it is given, and add no key that is not in the list it belongs to.',
  '',
  'The request ends with that object with every key already in place and every term list empty.',
  'Copy it and change nothing in it but the empty term lists: do not add a key, do not remove one,',
  'do not reorder them, and do not rewrite one.',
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
    '',
    'The skeleton to fill in:',
    planSkeleton(criteria),
  ].join('\n');
}

/**
 * The plan's shape with this request's ids already in place as its keys, for the model to fill in.
 *
 * Keying the terms by id stopped the Router restating a whole criterion line as an id, and listing
 * the keys told it which list each belonged to — but it still answered a plan that `coversRequest`
 * refused often enough for a live run to fall back without the suite noticing, which is how
 * SUP-1278 went unseen in the first place. An id the model never has to place cannot be misplaced
 * or mistyped, and what is left for it to decide is the terms, which is the part of a plan a model
 * is actually for.
 */
function planSkeleton(criteria: CohortCriteria): string {
  return JSON.stringify(
    {
      probeTerms: Object.fromEntries(criteria.attributeClasses.map((id) => [id, [] as string[]])),
      narrowingTerms: Object.fromEntries(criteria.criteria.map((criterion) => [criterion.id, [] as string[]])),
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
  '              "values":[{"criterionId":"<a criterion id>","value":"<a value of that criterion>"|null}],',
  '              "attributeClassesPresent":{"<an attribute class id>":true|false}}]}',
  '',
  'The request gives you two different lists of ids, and they are not interchangeable:',
  '- the **criterion ids** are the only ids "criterionId" may take;',
  '- the **attribute class ids** are the only keys "attributeClassesPresent" may have.',
  'An id from one list is never valid in the other, even where the two lists share a name.',
  'Every id you write is copied from the list it belongs to, never formed from a note. A finding',
  'that uses an id from the wrong list is discarded and the note is counted as unread.',
  '',
  'Rules:',
  '- One entry per note you were given, in the order you were given them.',
  '- "values" has one entry per criterion id, in the order the criteria are listed.',
  '- "value" must be a member of that criterion\'s own value list, or null when the note does not',
  '  state it. Never a value you inferred from something other than the note.',
  '- Where a criterion asks for the whole number the note states, report that number as a string',
  '  and stop there. Which band it falls in is not yours to work out — the number is the whole',
  '  answer, and this application puts it in its band itself.',
  '- "attributeClassesPresent" has one key per attribute class id — all of them, every time, and',
  '  no other key — with true when this note states a value for that class and false when it does',
  '  not, including when the note says the measurement was not done, not requested, not reported or',
  '  not available. A statement that something was not measured is not a value for it.',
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
    `attributeClassesPresent must have exactly these keys: ${args.attributeClasses.join(', ')}`,
    '',
    'Criteria, with what each value must be:',
    ...args.criterionIds.map((id) => `- ${id}: ${answerFor(id)}`),
    '',
    'Attribute classes to report presence for:',
    ...args.attributeClasses.map((id) => `- ${id}`),
    '',
    `Reminder: criterionId is one of ${args.criterionIds.join(', ')} and nothing else.`,
    '',
    // How this corpus phrases the facts, the way `planningUserPrompt` already states what the
    // notes contain. It is here so "line of systemic therapy" means the same thing to the model as
    // it does to the criterion: without it the Router read *"Two earlier lines of systemic
    // treatment have failed; a further regimen begins now"* as a second line on one note and a
    // third on another, from the same sentence (SUP-1278, measured over the committed corpus).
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
 * What a criterion's `value` must be: a member of its closed value list, or — for a criterion whose
 * values are bands over a number — the number the note states.
 *
 * The second case is the SUP-1278 follow-up. Asking for `45-54` asks the model to read 53 out of a
 * note *and* put it in a band, and the band is the part it got wrong; asking for the number leaves
 * it with only the reading, which is what it is for. `normaliseValue` does the rest, and a model
 * that names a band anyway is still answering a value from the list and is taken at its word.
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
