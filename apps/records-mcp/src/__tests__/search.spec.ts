import { describe, expect, it } from 'vitest';

import { loadDataset } from '../records/corpus.js';
import { DEFAULT_LIMIT, listCohortCandidates, readNote, searchNotes } from '../records/search.js';
import { CLINIC_DATASET } from './paths.js';

const dataset = loadDataset(CLINIC_DATASET);

describe('search_notes', () => {
  it('answers with the line it matched and the note it is in', () => {
    const result = searchNotes(dataset, ['Coded C50.9'], 5);
    expect(result.datasetId).toBe('clinic-records');
    expect(result.noteCount).toBe(120);
    expect(result.matches.length).toBe(5);
    for (const match of result.matches) {
      expect(match.excerpt.toLowerCase()).toContain('coded c50.9');
      expect(match.line).toBeGreaterThan(0);
      expect(dataset.note(match.noteId)?.lines[match.line - 1]?.trim()).toBe(match.excerpt);
    }
  });

  it('is case-insensitive and de-duplicates the terms it was given', () => {
    const mixed = searchNotes(dataset, ['ECOG', 'ecog', '  ecog  '], 10);
    expect(new Set(mixed.matches.map((match) => match.term))).toEqual(new Set(['ecog']));
  });

  it('says when the limit cut the list, so a caller cannot read it as the whole corpus', () => {
    const cut = searchNotes(dataset, ['Record'], 3);
    expect(cut.truncated).toBe(true);
    const whole = searchNotes(dataset, ['no such phrase anywhere'], DEFAULT_LIMIT);
    expect(whole.truncated).toBe(false);
    expect(whole.matches).toEqual([]);
  });

  it('is ordered by note reference, so two runs answer identically', () => {
    const once = searchNotes(dataset, ['ECOG 1'], 40);
    const twice = searchNotes(dataset, ['ECOG 1'], 40);
    expect(twice).toEqual(once);
    const ids = once.matches.map((match) => match.noteId);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('read_note', () => {
  it('returns the note in full', () => {
    const note = readNote(dataset, 'CLN-0001');
    expect(note?.text.startsWith('SYNTHETIC DATA')).toBe(true);
    expect(note?.text).toContain('DISCHARGE SUMMARY');
  });

  it('returns nothing for a reference the dataset does not hold', () => {
    expect(readNote(dataset, '../../etc/passwd')).toBeUndefined();
    expect(readNote(dataset, 'CLN-9999')).toBeUndefined();
  });
});

describe('list_cohort_candidates', () => {
  it('narrows the corpus and reports what each candidate matched', () => {
    const result = listCohortCandidates(dataset, ['C50.9', 'C34.1'], 500);
    expect(result.noteCount).toBe(120);
    expect(result.truncated).toBe(false);
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) {
      expect(candidate.matchedTerms.length).toBeGreaterThan(0);
      const text = dataset.note(candidate.noteId)?.text.toLowerCase() ?? '';
      for (const term of candidate.matchedTerms) expect(text).toContain(term);
    }
  });

  /**
   * The funnel the corpus is built around (data/synthetic/README.md): 79 of the
   * 120 notes carry the C50 code. The narrowing tool is what the agent counts
   * against, so the number it reports is asserted here and not only in the
   * generator.
   */
  it('finds the 79 notes coded C50.9', () => {
    const result = listCohortCandidates(dataset, ['c50.9'], 500);
    expect(result.candidates).toHaveLength(79);
  });

  it('finds nothing for biomarker X, because nothing in the corpus mentions it', () => {
    const result = listCohortCandidates(dataset, ['biomarker x', 'biomarker-x', 'receptor assay result'], 500);
    expect(result.candidates).toEqual([]);
    expect(result.noteCount).toBe(120);
  });

  /**
   * No terms is not no notes (SUP-1280): an empty list narrows by nothing, which is what an agent
   * means when it has established that the corpus fits inside one answer. A caller that wanted
   * nothing back would not call.
   */
  it('answers with the whole corpus when there is nothing to narrow by', () => {
    const result = listCohortCandidates(dataset, [], 500);
    expect(result.candidates).toHaveLength(120);
    expect(result.noteCount).toBe(120);
    expect(result.truncated).toBe(false);
    for (const candidate of result.candidates) expect(candidate.matchedTerms).toEqual([]);
  });

  /** A term list of nothing but blanks is a list of no terms. */
  it('treats blank terms as no terms at all', () => {
    expect(listCohortCandidates(dataset, ['  ', ''], 500).candidates).toHaveLength(120);
  });

  /** The limit still bounds it: an unnarrowed corpus larger than one answer is still truncated. */
  it('reports a corpus that does not fit the limit as truncated', () => {
    const result = listCohortCandidates(dataset, [], 20);
    expect(result.candidates).toHaveLength(20);
    expect(result.truncated).toBe(true);
    expect(result.noteCount).toBe(120);
  });
});
