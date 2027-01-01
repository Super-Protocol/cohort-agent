import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Dataset, listCohortCandidates, loadDataset, readNote, searchNotes } from '@cohort-agent/records-mcp';

import type { CandidateResult, NoteResult, RecordsPort, SearchResult } from '../records.client.js';

/** Repository root, from `apps/node/src/agent/__tests__`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

export const CLINIC_DATASET = join(repoRoot, 'data', 'synthetic', 'clinic-records');
export const PHARMA_BRIEF = join(repoRoot, 'data', 'synthetic', 'pharma', 'study-brief.json');

/**
 * Laboratory A's dataset: 900 pseudonymous identifiers, 31 of them shared with the Clinic's
 * matching cohort (`data/synthetic/generate.mjs`). The shared count is what a PSI run between the
 * two is checked against — arithmetic the generator fixed, not a number a test asserts of itself.
 */
export const LAB_A_DATASET = join(repoRoot, 'data', 'synthetic', 'lab-a-assays');
export const LAB_A_SHARED_WITH_CLINIC = 31;

/**
 * Laboratory B's own assay corpus (`data/synthetic/generate.mjs`).
 *
 * Named beside A's because a suite that asks **two** laboratories has to give
 * each of them a dataset of its own: two Pods pointed at one corpus would be two
 * organizations holding the same identifiers, which is the one thing a private
 * set intersection is there to be about (SUP-1420).
 */
export const LAB_B_DATASET = join(repoRoot, 'data', 'synthetic', 'lab-b-assays');

/**
 * The records server's own functions, called in process.
 *
 * For the unit tests: the three tools are the same code the MCP server registers,
 * so what is skipped is the transport and nothing else. The end-to-end suite runs
 * the real server over the real transport, which is where the transport is the
 * thing under test.
 */
export class LocalRecords implements RecordsPort {
  readonly calls: Array<{ tool: string; argument: unknown }> = [];
  readonly #dataset: Dataset;

  constructor(directory = CLINIC_DATASET) {
    this.#dataset = loadDataset(directory);
  }

  async listCohortCandidates(terms: readonly string[], limit: number): Promise<CandidateResult> {
    this.calls.push({ tool: 'list_cohort_candidates', argument: [...terms] });
    const result = listCohortCandidates(this.#dataset, terms, limit);
    // The server answers over MCP as JSON, so the node's own schema is what shapes
    // the value it reads. Round-tripping here keeps that true for the unit tests
    // as well, rather than handing the agent the server's in-memory object.
    return {
      ...result,
      candidates: result.candidates.map((candidate) => ({ ...candidate, matchedTerms: [...candidate.matchedTerms] })),
    };
  }

  async searchNotes(terms: readonly string[], limit: number): Promise<SearchResult> {
    this.calls.push({ tool: 'search_notes', argument: [...terms] });
    const result = searchNotes(this.#dataset, terms, limit);
    return { ...result, matches: result.matches.map((match) => ({ ...match })) };
  }

  async readNote(noteId: string): Promise<NoteResult> {
    this.calls.push({ tool: 'read_note', argument: noteId });
    const note = readNote(this.#dataset, noteId);
    return note === undefined ? { noteId, found: false } : { noteId, found: true, text: note.text };
  }
}

/** A records server that is there and holds nothing — a node with no dataset pointer. */
export class EmptyRecords implements RecordsPort {
  async listCohortCandidates(): Promise<CandidateResult> {
    return { datasetId: '', noteCount: 0, candidates: [], truncated: false };
  }

  async searchNotes(): Promise<SearchResult> {
    return { datasetId: '', noteCount: 0, matches: [], truncated: false };
  }

  async readNote(noteId: string): Promise<NoteResult> {
    return { noteId, found: false };
  }
}

/**
 * A dataset holding only the named notes, copied out of the committed corpus.
 *
 * Used where a test has to predict every model call — a scripted answer per batch
 * — and 120 notes would make the script longer than the behaviour it checks. The
 * notes themselves are still the committed ones: all synthetic clinical text in
 * this repository lives under `data/synthetic/` and nowhere else (ADR-007 item 8).
 */
export function subsetDataset(noteIds: readonly string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'cohort-subset-'));
  mkdirSync(join(directory, 'notes'));
  const descriptor = JSON.parse(readFileSync(join(CLINIC_DATASET, 'dataset.json'), 'utf8')) as Record<string, unknown>;
  for (const noteId of noteIds) {
    copyFileSync(join(CLINIC_DATASET, 'notes', `${noteId}.txt`), join(directory, 'notes', `${noteId}.txt`));
  }
  writeFileSync(
    join(directory, 'dataset.json'),
    JSON.stringify({ ...descriptor, noteCount: noteIds.length }, null, 2),
    'utf8',
  );
  return directory;
}
