import { describe, expect, it } from 'vitest';

import { PATH_BUDGET, shorten, shortenedLabel, shortenPath } from './identifiers';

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
