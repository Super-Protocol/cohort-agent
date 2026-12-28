import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(source, 'fixtures');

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
 *
 * What is checked is the directory an import *resolves to*, not the spelling of
 * the path to it (SUP-1276). The guard used to look for three literal prefixes —
 * `@/fixtures`, `../fixtures`, `./fixtures` — and every component in the tree
 * sits two levels down at `src/components/<group>/X.tsx`, so the one spelling it
 * would actually be written with, `../../fixtures/session`, was the one spelling
 * the guard could not see.
 */
describe('nothing a deployment serves imports fixture data', () => {
  const rendered = files(source).filter(
    (file) =>
      !file.endsWith('.stories.tsx') &&
      !file.endsWith('.spec.ts') &&
      !file.endsWith('.spec.tsx') &&
      !file.startsWith(fixtures + sep) &&
      !file.startsWith(join(source, 'test') + sep),
  );

  it('has something to check', () => {
    // A rename that emptied this list would make every assertion below pass.
    expect(rendered.length).toBeGreaterThan(20);
    expect(rendered).toContain(join(source, 'app', 'page.tsx'));
    expect(rendered).toContain(join(source, 'components', 'board', 'DemoBoard.tsx'));
  });

  it('imports nothing that resolves into the fixtures directory', () => {
    const offenders = rendered.filter((file) => fixtureImports(file, readFileSync(file, 'utf8')).length > 0);
    expect(offenders.map((file) => file.slice(source.length + 1))).toEqual([]);
  });

  /**
   * The guard checked against itself, because the previous one passed every day
   * it was run and would have passed the one night it was needed. Each line is a
   * real spelling of the same import, written from the depth the file that writes
   * it actually sits at.
   */
  describe('sees the import however it is spelled', () => {
    const component = join(source, 'components', 'board', 'DemoBoard.tsx');
    const page = join(source, 'app', 'page.tsx');
    const atSourceRoot = join(source, 'lib.ts');

    it.each([
      [component, "import { pharma } from '../../fixtures/session';"],
      [component, "import { pharma } from '@/fixtures/session';"],
      [component, "import { pharma } from '@/fixtures';"],
      [component, "import type { Pharma } from '../../fixtures/session';"],
      [component, "export { pharma } from '../../fixtures/session';"],
      [component, "export * from '@/fixtures/session';"],
      [component, "import '../../fixtures/session';"],
      [component, "const { pharma } = await import('../../fixtures/session');"],
      [component, "const { pharma } = require('../../fixtures/session');"],
      [component, "import { pharma } from '../../../src/fixtures/session';"],
      [page, "import { pharma } from '../fixtures/session';"],
      [atSourceRoot, "import { pharma } from './fixtures/session';"],
    ])('catches %s importing %s', (file, line) => {
      expect(fixtureImports(file, line)).toHaveLength(1);
    });

    it.each([
      [component, "import { cn } from '@/lib/cn';"],
      [component, "import { narrow } from '../../test/narrow';"],
      [component, "import { boardLabs } from '@/fixtures-archive/session';"],
      [component, "import { helper } from '../../lib/fixtures-helper';"],
      [component, "import { PSI } from '@openmined/psi.js';"],
      // A bare specifier is a package, not our directory, whatever it is called.
      [component, "import { pharma } from 'fixtures/session';"],
      // Prose about the file is not an import of it, and `page.tsx` has such a line.
      [page, ' * There is no fixture import here — `src/fixtures/session.ts` is for the stories.'],
    ])('leaves %s importing %s alone', (file, line) => {
      expect(fixtureImports(file, line)).toEqual([]);
    });
  });
});

/**
 * Every module specifier `text` imports, in any spelling a bundler accepts:
 * `from '…'`, a side-effect `import '…'`, a dynamic `import('…')` and `require('…')`.
 */
function specifiers(text: string): string[] {
  return [...text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"])([^'"\n]+)\1/g)].map((match) => match[2]);
}

/**
 * The specifiers in `text` that resolve into `src/fixtures`, as imported from `file`.
 *
 * `@/` is the alias the app, the runner and the editor all map to `src`, so it is
 * resolved the same way here; a relative specifier is resolved against the file
 * that writes it, which is what makes the depth of the file stop mattering. A bare
 * specifier is a package and is left alone.
 */
function fixtureImports(file: string, text: string): string[] {
  return specifiers(text).filter((specifier) => {
    const resolved = specifier.startsWith('@/')
      ? join(source, specifier.slice(2))
      : specifier.startsWith('.')
        ? resolve(dirname(file), specifier)
        : null;
    return resolved !== null && (resolved === fixtures || resolved.startsWith(fixtures + sep));
  });
}

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return files(path);
    return path.endsWith('.ts') || path.endsWith('.tsx') ? [path] : [];
  });
}
