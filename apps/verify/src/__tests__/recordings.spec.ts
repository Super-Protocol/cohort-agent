import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { describe, expect, it } from 'vitest';

import { loadTrustAnchor } from '../verify/anchor.js';
import { isDirectory } from '../verify/bundle.js';
import { renderText } from '../verify/render.js';
import { verifyBundle } from '../verify/verify.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const recordings = join(repoRoot, 'recordings');

/**
 * `verify` over every receipt bundle committed under `recordings/` (ADR-007 item 3).
 *
 * The recorded session of the video is committed there and this is what holds it to its own claim:
 * the last scene says anybody can repeat the check from a fresh clone, so CI repeats it on every
 * commit, offline, with no stand and no network.
 *
 * It passes with no recordings at all on purpose. The bundle arrives with the recording (SUP-1252)
 * and this suite is what it has to satisfy when it does; a test that failed until then would be a
 * red build with nothing to fix, and one added afterwards would be a check written to agree with
 * the artefact it is checking.
 */
describe('verify over the committed recordings', () => {
  it('verifies every recorded session in the repository', async () => {
    const bundles = await bundleDirectories();
    if (bundles.length === 0) {
      expect(bundles).toEqual([]);
      return;
    }

    for (const bundle of bundles) {
      // A recording is held to what the repository published about the clouds it ran on. The
      // committed `policies/` carries the officer keys and no roots — roots are pinned per cloud at
      // deploy time — so a recording commits the deployed packs beside it as `anchor/`, and this is
      // where a recording without one comes out INCOMPLETE rather than quietly VERIFIED.
      const beside = join(bundle, '..', 'anchor');
      const anchor = await loadTrustAnchor((await isDirectory(beside)) ? beside : join(repoRoot, 'policies'));
      const report = await verifyBundle(bundle, { anchor });
      const transcript = `${bundle}\n${renderText(report, { verbose: true })}`;
      expect(report.failures, transcript).toEqual([]);
      expect(report.missing, transcript).toEqual([]);
      expect(report.verdict).toBe('VERIFIED');
    }
  }, 120_000);
});

/** Every directory under `recordings/` that holds a bundle manifest, at either nesting level. */
async function bundleDirectories(): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    if (entries.includes(MANIFEST_FILE)) {
      found.push(dir);
      return;
    }
    if (depth === 0) return;
    for (const entry of entries) await walk(join(dir, entry), depth - 1);
  };
  // `recordings/<date>/` holds one session, or several named directories inside it.
  await walk(recordings, 2);
  return found.sort();
}
