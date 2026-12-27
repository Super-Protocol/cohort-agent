import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DatasetError, loadDataset } from '../records/corpus.js';
import { CLINIC_DATASET } from './paths.js';

/** A copy of the committed dataset, so a test can break one file of it. */
function copyClinic(mutate: (directory: string) => void): string {
  const directory = join(mkdtempSync(join(tmpdir(), 'cohort-dataset-')), 'clinic');
  cpSync(CLINIC_DATASET, directory, { recursive: true });
  mutate(directory);
  return directory;
}

describe('the committed Clinic corpus', () => {
  const dataset = loadDataset(CLINIC_DATASET);

  it('is the dataset the Cedar entity set declares', () => {
    expect(dataset.descriptor.datasetId).toBe('clinic-records');
    expect(dataset.descriptor.synthetic).toBe(true);
    expect(dataset.descriptor.organization).toBe('clinic');
  });

  it('holds the number of notes its descriptor declares', () => {
    expect(dataset.notes).toHaveLength(dataset.descriptor.noteCount);
    expect(dataset.notes).toHaveLength(120);
  });

  it('starts every note with the SYNTHETIC DATA header (ADR-007 item 8)', () => {
    for (const note of dataset.notes) expect(note.text.startsWith('SYNTHETIC DATA')).toBe(true);
  });

  /**
   * The absence of biomarker X is the hinge of the scene, so it is asserted here
   * rather than left to the generator's good intentions: if a later corpus change
   * let the word in, the Clinic's agent would stop having anything to discover.
   */
  it('mentions biomarker X nowhere, in any spelling', () => {
    const spellings = ['biomarker', 'biomarker x', 'receptor status', 'assay result'];
    for (const note of dataset.notes) {
      const text = note.text.toLowerCase();
      for (const spelling of spellings) expect(text).not.toContain(spelling);
    }
  });

  it('answers a note by its reference and nothing for an unknown one', () => {
    expect(dataset.note('CLN-0001')?.noteId).toBe('CLN-0001');
    expect(dataset.note('CLN-9999')).toBeUndefined();
  });
});

describe('loadDataset refuses', () => {
  it('a note without the SYNTHETIC DATA header', () => {
    const directory = copyClinic((root) => {
      writeFileSync(join(root, 'notes', 'CLN-0001.txt'), 'DISCHARGE SUMMARY\nRecord CLN-0001\n');
    });
    expect(() => loadDataset(directory)).toThrow(DatasetError);
    expect(() => loadDataset(directory)).toThrow(/SYNTHETIC DATA header/);
  });

  it('a descriptor that does not declare synthetic: true', () => {
    const directory = copyClinic((root) => {
      const descriptor = JSON.parse(readFileSync(join(root, 'dataset.json'), 'utf8')) as Record<string, unknown>;
      descriptor.synthetic = false;
      writeFileSync(join(root, 'dataset.json'), JSON.stringify(descriptor));
    });
    expect(() => loadDataset(directory)).toThrow(/synthetic: true/);
  });

  it('a descriptor whose note count does not match the directory', () => {
    const directory = copyClinic((root) => {
      const descriptor = JSON.parse(readFileSync(join(root, 'dataset.json'), 'utf8')) as Record<string, unknown>;
      descriptor.noteCount = 7;
      writeFileSync(join(root, 'dataset.json'), JSON.stringify(descriptor));
    });
    expect(() => loadDataset(directory)).toThrow(/declares 7 notes/);
  });
});
