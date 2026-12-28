import type { Dataset, Note } from './corpus.js';

/**
 * The three read operations behind the MCP tools (architecture 5.3).
 *
 * `listCohortCandidates` takes an empty term list as "narrow by nothing" and answers with the
 * whole corpus; `searchNotes` requires at least one term. See the comment on each.
 *
 * They are deliberately plain functions over an in-memory corpus: the tools are
 * read-only, so there is nothing to transact, and the agent's run has to be
 * reproducible, so every answer is ordered by note reference rather than by a
 * relevance score that could move between runs.
 */

export interface NoteMatch {
  readonly noteId: string;
  /** The term that matched, lower-cased as it was searched for. */
  readonly term: string;
  /** The line it matched on, trimmed. Raw note text — it stays inside the perimeter. */
  readonly excerpt: string;
  /** 1-based line number, so a reader can find the excerpt in the note. */
  readonly line: number;
}

export interface SearchResult {
  readonly datasetId: string;
  /** Notes searched. The agent reports coverage against this, not against a guess. */
  readonly noteCount: number;
  readonly matches: readonly NoteMatch[];
  /** True when `limit` cut the list; the agent must not read a truncated list as "all of them". */
  readonly truncated: boolean;
}

export interface CandidateNote {
  readonly noteId: string;
  /** Which of the requested terms this note matched, in the order they were given. */
  readonly matchedTerms: readonly string[];
}

export interface CandidateResult {
  readonly datasetId: string;
  readonly noteCount: number;
  readonly candidates: readonly CandidateNote[];
  readonly truncated: boolean;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;

/**
 * Every note line that contains one of `terms`, case-insensitively.
 *
 * Substring matching and nothing cleverer: the terms come from the agent's plan
 * and the reading is done by the model, so a stemmer here would only make the
 * narrowing step harder to explain and harder to reproduce.
 */
export function searchNotes(dataset: Dataset, terms: readonly string[], limit = DEFAULT_LIMIT): SearchResult {
  const needles = normalise(terms);
  const matches: NoteMatch[] = [];
  let truncated = false;

  for (const note of dataset.notes) {
    for (const [index, line] of note.lines.entries()) {
      const haystack = line.toLowerCase();
      for (const term of needles) {
        if (!haystack.includes(term)) continue;
        if (matches.length >= bound(limit)) {
          truncated = true;
          break;
        }
        matches.push({ noteId: note.noteId, term, excerpt: line.trim(), line: index + 1 });
      }
      if (truncated) break;
    }
    if (truncated) break;
  }

  return { datasetId: dataset.descriptor.datasetId, noteCount: dataset.notes.length, matches, truncated };
}

/** One note, in full. The only tool that returns a whole record. */
export function readNote(dataset: Dataset, noteId: string): Note | undefined {
  return dataset.note(noteId);
}

/**
 * The notes that match at least one of `terms` — the narrowing step before the
 * agent reads anything.
 *
 * It answers with `noteCount` as well as the candidates so that "how much of the
 * dataset did you look at" has an answer that does not depend on the agent having
 * counted correctly.
 *
 * **No terms is not no notes.** An empty list narrows by nothing and answers with every note in
 * the corpus, each with no matched term, because that is what an agent means when it has
 * established that the corpus fits inside one answer and has nothing to narrow by (SUP-1280). A
 * caller that wants nothing back asks for nothing at all; `search_notes`, whose answer is lines
 * around a needle, still requires one.
 */
export function listCohortCandidates(
  dataset: Dataset,
  terms: readonly string[],
  limit = DEFAULT_LIMIT,
): CandidateResult {
  const needles = normalise(terms);
  const candidates: CandidateNote[] = [];
  let truncated = false;

  for (const note of dataset.notes) {
    const haystack = note.text.toLowerCase();
    const matchedTerms = needles.filter((term) => haystack.includes(term));
    if (needles.length > 0 && matchedTerms.length === 0) continue;
    if (candidates.length >= bound(limit)) {
      truncated = true;
      break;
    }
    candidates.push({ noteId: note.noteId, matchedTerms });
  }

  return { datasetId: dataset.descriptor.datasetId, noteCount: dataset.notes.length, candidates, truncated };
}

function normalise(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const term of terms) {
    const needle = term.trim().toLowerCase();
    if (needle !== '') seen.add(needle);
  }
  return [...seen];
}

function bound(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) return DEFAULT_LIMIT;
  return Math.min(limit, MAX_LIMIT);
}
