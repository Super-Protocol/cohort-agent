import { randomBytes } from 'node:crypto';

/**
 * The session ids this node mints: `s-` and a ULID (ADR-010 §5.1).
 *
 * A ULID and not a UUID because the id is read aloud, typed into
 * `verify --session`, and sorted: its first ten characters are the millisecond it
 * was minted in, so lexicographic order is chronological order, and the alphabet
 * is Crockford base32 — no `I`, `L`, `O` or `U` — so a transcribed id is
 * unambiguous. `sessionIdSchema` in `@cohort-agent/schemas` is the same shape from
 * the other side: a responder holds a **caller's** id to it before opening a
 * receipt store named after it.
 *
 * Twenty-six characters is 48 bits of timestamp and 80 bits of randomness, which
 * is the specification's own split. No monotonic counter within a millisecond:
 * what two ids minted in one millisecond need is to differ, and 80 random bits
 * is that; what an ordering within a millisecond would buy is nothing any reader
 * of a session list can use.
 *
 * Written here rather than taken from `npm:ulid` for the reason the rest of this
 * repository avoids a dependency it can read in twenty lines: this is in the
 * measured node image, and a transitive dependency of a generator is a digest
 * nobody can account for.
 */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function mintSessionId(now: number = Date.now(), randomness: Uint8Array = randomBytes(10)): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIME) {
    // Unreachable with a clock; stated because the encoding below would silently
    // produce a shorter id or roll over, and an id that does not match the shape
    // a responder validates is a session nobody can file under.
    throw new Error(`${now} is not a millisecond a ULID can carry`);
  }
  if (randomness.length < 10) throw new Error('a ULID needs 80 bits of randomness');
  return `s-${encodeTime(now)}${encodeRandom(randomness)}`;
}

/** The last millisecond 48 bits can name: 10889-08-02T05:31:50.655Z. */
const MAX_TIME = 2 ** 48 - 1;

/** The millisecond, as ten characters of base32, most significant first. */
function encodeTime(now: number): string {
  let value = now;
  let out = '';
  for (let index = 0; index < 10; index += 1) {
    out = CROCKFORD[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

/** Eighty bits of randomness, as sixteen characters of base32. */
function encodeRandom(randomness: Uint8Array): string {
  let value = 0n;
  for (const byte of randomness.slice(0, 10)) value = (value << 8n) | BigInt(byte);
  let out = '';
  for (let index = 0; index < 16; index += 1) {
    out = CROCKFORD[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}
