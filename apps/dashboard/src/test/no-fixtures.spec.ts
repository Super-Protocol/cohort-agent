import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The seam the design left, held open.
 *
 * `src/fixtures/session.ts` is made-up data: digests nobody attested to, hashes
 * of nothing, counts of records that do not exist. It is there so the stories and
 * the design check can render every state, and the one thing that must never
 * happen is for it to reach the screen a deployment serves.
 *
 * Checking the import graph rather than the rendering is deliberate: a component
 * that renders a fixture renders it perfectly, and no assertion about pixels
 * would tell the difference. An import cannot be hidden.
 */
describe('nothing a deployment serves imports fixture data', () => {
  const rendered = files(source).filter(
    (file) =>
      !file.endsWith('.stories.tsx') &&
      !file.endsWith('.spec.ts') &&
      !file.endsWith('.spec.tsx') &&
      !file.startsWith(join(source, 'fixtures')) &&
      !file.startsWith(join(source, 'test')),
  );

  it('has something to check', () => {
    // A rename that emptied this list would make every assertion below pass.
    expect(rendered.length).toBeGreaterThan(20);
    expect(rendered).toContain(join(source, 'app', 'page.tsx'));
    expect(rendered).toContain(join(source, 'components', 'board', 'DemoBoard.tsx'));
  });

  it.each(['@/fixtures', '../fixtures', './fixtures'])('imports nothing from %s', (specifier) => {
    const offenders = rendered.filter((file) => readFileSync(file, 'utf8').includes(`from '${specifier}`));
    expect(offenders.map((file) => file.slice(source.length + 1))).toEqual([]);
  });
});

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return files(path);
    return path.endsWith('.ts') || path.endsWith('.tsx') ? [path] : [];
  });
}
