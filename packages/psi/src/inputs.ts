import { PsiError } from './errors.js';

/**
 * What may be handed to the protocol, and how a size is reported.
 *
 * The application hashes identifiers before they reach PSI (architecture 5.4: "hashed identifiers
 * as inputs"), and this is where that stops being a convention. A party refuses anything that is
 * not a lower-case SHA-256 hex digest, so a medical record number cannot reach the library through
 * a caller that forgot the hash — the kind of mistake no test of the happy path would catch.
 */

const HASHED_IDENTIFIER = /^[0-9a-f]{64}$/;

/**
 * Buckets for `psi.input_size_self_bucket` (architecture 7).
 *
 * Set sizes are public in every candidate protocol — they are inferable from the message lengths —
 * so a receipt that printed the exact size would leak nothing the peer does not already have. It
 * would leak it to every *reader of the bundle*, which is the published artefact, so the receipt
 * carries the decade and the storyboard may not claim sizes are hidden (ADR-008).
 */
const BUCKETS: readonly (readonly [limit: number, label: string])[] = [
  [0, '0'],
  [10, '1-10'],
  [100, '11-100'],
  [1_000, '101-1000'],
  [10_000, '1001-10000'],
  [100_000, '10001-100000'],
];

export function inputSizeBucket(size: number): string {
  if (!Number.isInteger(size) || size < 0) {
    throw new PsiError('inputs', 'a set size is a non-negative integer', { context: { size } });
  }
  for (const [limit, label] of BUCKETS) {
    if (size <= limit) return label;
  }
  return '100001+';
}

/**
 * Check a party's own input set and return it as the library wants it.
 *
 * Duplicates are refused rather than deduplicated. In cardinality mode the client learns how many
 * of *its own* items matched, so a set holding the same identifier twice reports two matches for
 * one patient: the count the gateway then bounds would not be a count of people. Silently
 * deduplicating would hide a caller's bug behind a number that looks right.
 *
 * What comes back is a copy. A party holds its inputs until round 1, which is after this check
 * ran, so returning the caller's own array would let a mutation put back exactly what was refused.
 */
export function checkInputs(inputs: readonly string[], side: 'client' | 'server'): readonly string[] {
  if (inputs.length === 0) {
    throw new PsiError('inputs', `the ${side} brought no identifiers; there is no session to run`);
  }
  const seen = new Set<string>();
  for (const input of inputs) {
    if (!HASHED_IDENTIFIER.test(input)) {
      // The offending value is never in the message: it is the thing this check exists to keep
      // out of the protocol, and a log line is not a safe place for it either.
      throw new PsiError('inputs', `the ${side} brought an identifier that is not a sha-256 hex digest`, {
        context: { side, size: inputs.length },
      });
    }
    if (seen.has(input)) {
      throw new PsiError('inputs', `the ${side}'s identifiers are not distinct`, {
        context: { side, size: inputs.length, distinct: seen.size },
      });
    }
    seen.add(input);
  }
  return [...inputs];
}
