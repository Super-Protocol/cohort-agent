import { createHash } from 'node:crypto';

/**
 * Deterministic synthetic cohort identifiers, hashed the way the application
 * will hash them: SHA-256 over a salted MRN, hex-encoded.
 *
 * Both sides derive their sets from the same generator so the intersection is
 * known in advance and the measured result can be checked.
 */
const SALT = 'cohort-agent-spike-v1';

export const hashId = (mrn) =>
  createHash('sha256').update(`${SALT}:${mrn}`).digest('hex');

/** `count` identifiers starting at `offset` — overlap is offset arithmetic. */
export const makeSet = (count, offset = 0) => {
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = hashId(offset + i);
  return out;
};
