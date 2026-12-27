import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { repoRoot } from './paths.js';

const SYNTHETIC_ROOT = join(repoRoot, 'data', 'synthetic');

function everyFile(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath ?? entry.path, entry.name));
}

/**
 * ADR-007 item 8, as a test rather than as a convention: every file under
 * `data/synthetic/` starts with a `SYNTHETIC DATA` header. A comment marker is
 * allowed in front of it where the format needs one — `#` for the identifier
 * lists, `//` for the generator, a first JSON key for a descriptor — because the
 * rule is about what a reader sees first, not about byte zero.
 */
describe('data/synthetic', () => {
  const files = everyFile(SYNTHETIC_ROOT);

  it('holds the corpus the tests and the recording are built on', () => {
    expect(files.length).toBeGreaterThan(120);
  });

  it.each(files.map((file) => relative(repoRoot, file)))('%s starts with a SYNTHETIC DATA header', (relativePath) => {
    const text = readFileSync(join(repoRoot, relativePath), 'utf8');
    const firstLine = text.split('\n', 1)[0] ?? '';
    const opener = relativePath.endsWith('.json') ? `${firstLine}\n${text.split('\n', 2)[1] ?? ''}` : firstLine;
    expect(opener.replace(/^[#/*\s{"]+/, '')).toMatch(/^SYNTHETIC DATA/);
  });

  /**
   * The corpus is a pure function of the generator's seed, and the recording's
   * claim — same data, same criteria, same decision — depends on that. A corpus
   * edited by hand passes every other test in this file and breaks this one.
   */
  it('is exactly what generate.mjs produces', () => {
    const output = execFileSync(process.execPath, [join(SYNTHETIC_ROOT, 'generate.mjs'), '--check'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(output).toMatch(/files match the generator/);
  });
});
