import { sessionIdSchema } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { mintSessionId } from './session-id.js';

/**
 * The ids a node mints for a session (ADR-010 §5.1).
 *
 * Held to the very schema a **responder** holds a caller's id to, because that is
 * the contract: an id this node mints has to be one every other node will file
 * under, and the two checks are the same regular expression read from the two
 * ends.
 */
describe('a minted session id', () => {
  it('is s- and a ULID, which is the shape every responder validates', () => {
    for (let index = 0; index < 50; index += 1) {
      expect(sessionIdSchema.safeParse(mintSessionId()).success).toBe(true);
    }
  });

  it('carries the millisecond it was minted in, so ids sort chronologically', () => {
    const earlier = mintSessionId(1_767_000_000_000, new Uint8Array(10).fill(0xff));
    const later = mintSessionId(1_767_000_000_001, new Uint8Array(10).fill(0));

    // The whole point of a ULID over a UUID: the timestamp is the prefix, so a
    // list of ids read as text is a list in the order they were started — which
    // is the order the receipts index serves sessions in.
    expect(earlier < later).toBe(true);
    expect(earlier.slice(0, 12)).not.toBe(later.slice(0, 12));
  });

  it('differs between two ids minted in the same millisecond', () => {
    const ids = new Set(Array.from({ length: 200 }, () => mintSessionId(1_767_000_000_000)));

    // Eighty bits of randomness is what two sessions started in one millisecond
    // have to tell them apart; a collision here would file two sessions' receipts
    // into one store.
    expect(ids.size).toBe(200);
  });

  it('refuses a millisecond 48 bits cannot name, rather than rolling over', () => {
    expect(() => mintSessionId(2 ** 48)).toThrow(/not a millisecond/);
    expect(() => mintSessionId(-1)).toThrow(/not a millisecond/);
  });

  it('refuses to mint from less randomness than a ULID carries', () => {
    expect(() => mintSessionId(Date.now(), new Uint8Array(9))).toThrow(/80 bits/);
  });

  it('uses Crockford base32, so no I, L, O or U is ever in an id', () => {
    const ids = Array.from({ length: 100 }, () => mintSessionId());

    for (const id of ids) expect(id.slice(2)).not.toMatch(/[ILOU]/);
  });
});
