import { createHash } from 'node:crypto';

/**
 * Synthetic cohort identifiers, hashed the way the application hashes them: sha-256 over a salted
 * record number, lower-case hex. Both sides derive their sets from the same generator, so the
 * intersection is known before the protocol runs and a measured cardinality can be checked against
 * it rather than against itself.
 */
const SALT = 'cohort-agent-test-v1';

export function hashedIdentifier(recordNumber: number): string {
  return createHash('sha256').update(`${SALT}:${recordNumber}`).digest('hex');
}

/** `count` identifiers starting at `offset`; an overlap is offset arithmetic. */
export function identifierSet(count: number, offset = 0): string[] {
  return Array.from({ length: count }, (_, index) => hashedIdentifier(offset + index));
}

/** How many identifiers two such sets share. */
export function overlapOf(a: { count: number; offset: number }, b: { count: number; offset: number }): number {
  const low = Math.max(a.offset, b.offset);
  const high = Math.min(a.offset + a.count, b.offset + b.count);
  return Math.max(0, high - low);
}
