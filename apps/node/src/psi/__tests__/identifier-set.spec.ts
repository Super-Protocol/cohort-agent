import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { repoRoot } from '../../testing/cohort.js';
import { hashedIdentifier, pseudonymOf } from '../cohort-identifiers.js';
import { holdsIdentifiers, IDENTIFIER_FILE, IdentifierSetError, loadIdentifierSet } from '../identifier-set.js';

const HEADER = '# SYNTHETIC DATA — a test fixture, not a real person, record or dataset.';

function setIn(lines: readonly string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'cohort-identifiers-'));
  writeFileSync(join(directory, IDENTIFIER_FILE), `${lines.join('\n')}\n`, 'utf8');
  return directory;
}

describe("a laboratory's identifier set", () => {
  it('loads the committed set and hashes it into protocol inputs', () => {
    const set = loadIdentifierSet(join(repoRoot, 'data/synthetic/lab-a-assays'));
    expect(set.size).toBe(900);
    expect(set.identifiers).toHaveLength(900);
    for (const identifier of set.identifiers) expect(identifier).toMatch(/^[0-9a-f]{64}$/);
    expect([...set.identifiers].sort()).toEqual([...set.identifiers]);
    // The hashing is the one in `cohort-identifiers.ts` and not a second copy of it: a reference
    // the generator put in this set derives into a member of it.
    const shared = [...Array(120).keys()]
      .map((index) => hashedIdentifier(pseudonymOf(`CLN-${String(index + 1).padStart(4, '0')}`)))
      .filter((identifier) => set.identifiers.includes(identifier));
    expect(shared).toHaveLength(31);
  });

  it('tells an identifier dataset from a notes dataset', () => {
    expect(holdsIdentifiers(join(repoRoot, 'data/synthetic/lab-a-assays'))).toBe(true);
    expect(holdsIdentifiers(join(repoRoot, 'data/synthetic/clinic-records'))).toBe(false);
  });

  it('refuses a set with no synthetic-data header', () => {
    expect(() => loadIdentifierSet(setIn([pseudonymOf('a')]))).toThrow(/carries no SYNTHETIC DATA header/);
  });

  it('refuses a line that is not a pseudonymous identifier, without repeating it', () => {
    const directory = setIn([HEADER, 'patient-smith-john-1961']);
    try {
      loadIdentifierSet(directory);
      expect.unreachable('a raw identifier was loaded into an identifier set');
    } catch (error) {
      expect(error).toBeInstanceOf(IdentifierSetError);
      expect((error as Error).message).toMatch(/line 2 is not a pseudonymous identifier/);
      expect((error as Error).message).not.toContain('smith');
    }
  });

  it('refuses a repeated identifier, which would be one patient counted twice', () => {
    const repeated = pseudonymOf('CLN-0001');
    expect(() => loadIdentifierSet(setIn([HEADER, repeated, repeated]))).toThrow(/the same identifier twice/);
  });

  it('refuses a file with a header and nothing else', () => {
    expect(() => loadIdentifierSet(setIn([HEADER]))).toThrow(/lists no identifiers/);
  });

  it('refuses a directory with no set at all', () => {
    expect(() => loadIdentifierSet(mkdtempSync(join(tmpdir(), 'cohort-empty-')))).toThrow(/cannot be read/);
  });
});
