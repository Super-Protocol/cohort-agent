import { describe, expect, it } from 'vitest';

import { isDigest, normalizeDigest, PATH_BUDGET, shorten, shortenedLabel, shortenPath } from './identifiers';

/**
 * A digest and a path are shortened from opposite ends, and the whole point of
 * SUP-1336 is that the screen cannot do one to the other: `verify`'s trust anchor
 * is a directory, and its first eight characters (`/home/de`) name nothing a reader
 * can check.
 */
describe('shortenPath', () => {
  it('shows a path that fits exactly as the report wrote it', () => {
    expect(shortenPath('/etc/cohort-agent/anchor')).toBe('/etc/cohort-agent/anchor');
    expect(shortenPath('policies')).toBe('policies');
  });

  it('drops whole segments from the front and keeps the directory it names', () => {
    expect(shortenPath('/home/denis/qa/sup-1312/work/anchor')).toBe('…/denis/qa/sup-1312/work/anchor');
    expect(shortenPath('/home/auditor/cohort-agent/recordings/2026-12-28/anchor')).toBe(
      '…/recordings/2026-12-28/anchor',
    );
  });

  it('never draws more than the budget', () => {
    const deep = `/${Array.from({ length: 20 }, (_, index) => `segment-${index}`).join('/')}`;
    expect(shortenPath(deep).length).toBeLessThanOrEqual(PATH_BUDGET);
  });

  it('cuts a final segment longer than the budget rather than dropping it', () => {
    const leaf = `/var/lib/${'a'.repeat(60)}`;
    const short = shortenPath(leaf);
    expect(short.length).toBe(PATH_BUDGET);
    expect(short.startsWith('…')).toBe(true);
    expect(leaf.endsWith(short.slice(1))).toBe(true);
  });

  it('strips no framing: a path segment is not an algorithm name', () => {
    /* `normalizeDigest` reads `recordings/` as `sha256:` framing and drops it,
       which is right for a digest and wrong for every relative path. */
    expect(shortenPath('recordings/2026-12-28/anchor')).toBe('recordings/2026-12-28/anchor');
  });
});

describe('shortenedLabel', () => {
  it('carries the whole path as the full value, trimmed and otherwise untouched', () => {
    expect(shortenedLabel('  /home/denis/qa/sup-1312/work/anchor  ', 'path')).toEqual({
      short: '…/denis/qa/sup-1312/work/anchor',
      full: '/home/denis/qa/sup-1312/work/anchor',
    });
  });

  it('still shortens a digest by its head', () => {
    const digest = 'sha256:4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63';
    expect(shortenedLabel(digest, 'digest')).toEqual({
      short: shorten(digest, 'digest'),
      full: '4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63',
    });
  });
});

/**
 * Every digest in a real session bundle, by the shape it arrives in, and every
 * value that was drawn as one because its key ended in `id` (SUP-1349).
 */
describe('isDigest', () => {
  it('recognises the two framings the repository writes', () => {
    expect(isDigest('sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI')).toBe(true);
    expect(isDigest('sha256:4b18e2c7d9a03f6158b2c7e4d9a60f3b58172c4e9d0a6b3f81c5d2e7a4b90c63')).toBe(true);
  });

  it('recognises a bare digest: a hex hash, a span id, a key thumbprint', () => {
    expect(isDigest('6aebb6db0e35dc152260b0ec98f84ca3d4bce68ee2e7171796c2527d821ba7b5')).toBe(true);
    expect(isDigest('525f32490834524d')).toBe(true);
    expect(isDigest('wMrdlU1mUP7kUJl_gvHFM-7Dl0B2wQQ-rc_KCSPASqk')).toBe(true);
  });

  /* The four values the receipts panel showed as hashes, and the shape of each. */
  it('says no to an identifier a person wrote', () => {
    expect(isDigest('clinic:responder:0')).toBe(false);
    expect(isDigest('clinic:run-psi:requester')).toBe(false);
    expect(isDigest('s-cohort')).toBe(false);
    expect(isDigest('clinic-records')).toBe(false);
    expect(isDigest('spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/6aebb6db0e35')).toBe(false);
  });

  it('says no to a value that carries no digest at all', () => {
    expect(isDigest('')).toBe(false);
    expect(isDigest('allow')).toBe(false);
    expect(isDigest('4.16.0')).toBe(false);
    expect(isDigest('boundary.admitted')).toBe(false);
    /* A list of digests is not a digest: shortening it would draw the head of its
       first element and silently drop the rest. */
    expect(isDigest('525f32490834524d, ac16b745ec920d72')).toBe(false);
  });

  /* An odd count of hex characters is no digest, and twelve is a digest's head and
     not a digest — `digest12` is what the SPIFFE ID carries, already shortened. */
  it('says no to hex that is not a whole digest', () => {
    expect(isDigest('6aebb6db0e35')).toBe(false);
    expect(isDigest('6aebb6db0e35d')).toBe(false);
  });
});

describe('normalizeDigest', () => {
  it('drops a framing it knows and lower-cases the hex behind it', () => {
    expect(normalizeDigest('sha256:4B18E2C7D9A03F6158B2C7E4D9A60F3B')).toBe('4b18e2c7d9a03f6158b2c7e4d9a60f3b');
    expect(normalizeDigest('sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI')).toBe(
      'W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI',
    );
  });

  /**
   * The defect itself: `^[a-z0-9-]+[:/]` read `clinic:` as an algorithm name, so
   * the organization that ran the evaluation came off the value (SUP-1349). The
   * framing is a list of algorithm names now, and nothing else is framing.
   */
  it('leaves a value whose first segment is not an algorithm exactly as it came', () => {
    expect(normalizeDigest('clinic:responder:0')).toBe('clinic:responder:0');
    expect(normalizeDigest('recordings/2026-12-28/anchor')).toBe('recordings/2026-12-28/anchor');
    expect(normalizeDigest('spiffe://clinic.example/cohort-agent/node/6aebb6db0e35')).toBe(
      'spiffe://clinic.example/cohort-agent/node/6aebb6db0e35',
    );
  });
});
