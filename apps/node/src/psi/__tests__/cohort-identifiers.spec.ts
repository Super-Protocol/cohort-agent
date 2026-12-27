import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { repoRoot } from '../../testing/cohort.js';
import { hashedIdentifier, identifiersForReferences, PSEUDONYM, pseudonymOf } from '../cohort-identifiers.js';

/**
 * The identifier space is only useful if both sides derive it the same way, and the two sides are
 * written in different languages of the repository: `data/synthetic/generate.mjs` wrote the
 * laboratory files, and `cohort-identifiers.ts` is what the node applies to its own note
 * references. Nothing but a test over the committed corpus catches a drift between them.
 */
describe('the shared pseudonymous identifier space', () => {
  it('derives the shape a laboratory file is written in', () => {
    const pseudonym = pseudonymOf('CLN-0001');
    expect(pseudonym).toMatch(PSEUDONYM);
    // The generator's own derivation, written out rather than imported: a test that called the
    // same function could not tell the two implementations apart.
    const expected = createHash('sha256').update('cohort-agent-demo:CLN-0001').digest('hex').slice(0, 24);
    expect(pseudonym).toBe(`spid:${expected}`);
  });

  it('reproduces identifiers the committed laboratory set lists', () => {
    const file = readFileSync(join(repoRoot, 'data/synthetic/lab-a-assays/identifiers.txt'), 'utf8');
    const listed = new Set(file.split('\n').filter((line) => line.startsWith('spid:')));
    expect(listed.size).toBe(900);

    // Lab A's set was generated to share 31 identifiers with the Clinic's matching cohort. Which
    // 31 is the generator's business; that *some* of the Clinic's references derive into the set
    // and that the count is the declared one is what this file and the e2e between them assert.
    const notes = readFileSync(join(repoRoot, 'data/synthetic/clinic-records/dataset.json'), 'utf8');
    expect(JSON.parse(notes).noteCount).toBe(120);

    const shared = [...Array(120).keys()]
      .map((index) => pseudonymOf(`CLN-${String(index + 1).padStart(4, '0')}`))
      .filter((pseudonym) => listed.has(pseudonym));
    expect(shared.length).toBe(31);
  });

  it('hashes a pseudonym into what a party accepts, and nothing shorter', () => {
    expect(hashedIdentifier(pseudonymOf('CLN-0001'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('deduplicates and sorts, because a party refuses a set that is not distinct', () => {
    const identifiers = identifiersForReferences(['CLN-0002', 'CLN-0001', 'CLN-0001']);
    expect(identifiers).toHaveLength(2);
    expect([...identifiers].sort()).toEqual(identifiers);
    // Two notes about one patient are one member of a cohort: a count that kept both would not be
    // a count of people.
    expect(new Set(identifiers).size).toBe(identifiers.length);
  });
});
