import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { describe, expect, it } from 'vitest';

import { keyMaterialIn, loadTrustAnchor } from '../verify/anchor.js';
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

/**
 * Nothing committed under `recordings/` is a credential (SUP-1295, SUP-1296).
 *
 * The same CI gate, for the other thing a recording carries. A recording commits the deployed packs
 * beside its bundle so that `verify` has the per-cloud roots, and a deployed pack with a model
 * dependency carries `credentials.modelApiKey` — the Confidential Router key, which travels in the
 * organization pack and nowhere else (architecture 1, ADR-004 item 6). This repository is public.
 * An anchor pack is therefore the deployed pack minus `credentials`, `loadTrustAnchor` refuses one
 * that still has it, and this is what stops such a pack from landing by PR in the first place.
 *
 * The second case is the wider one and the reason this gate exists at all: a recording commits a
 * receipt bundle too, and the bundle carries the officer-signed trust section verbatim. While the
 * key lived inside that section no stripping could have helped — `verify` re-checks the signature
 * over those bytes. The key moved out of `trust` for that reason (SUP-1296), and this case is what
 * holds the result.
 *
 * Like the suite above it passes with no recordings at all: the artefact arrives with SUP-1252 and
 * this is what it has to satisfy when it does.
 */
describe('the recordings carry no key material', () => {
  it('publishes anchor packs, which are the deployed packs minus credentials', async () => {
    for (const directory of await anchorDirectories()) {
      for (const [path, pack] of await packsIn(directory)) {
        expect(
          (pack as { credentials?: unknown }).credentials,
          `${path} carries credentials — the Confidential Router API key`,
        ).toBeUndefined();
      }
      // And the stripped packs are still an anchor: an organization, its officer key, its roots.
      const anchor = await loadTrustAnchor(directory);
      expect(anchor.organizations.size, directory).toBeGreaterThan(0);
    }
  });

  it('commits no JSON with a credential anywhere in it', async () => {
    const offending: string[] = [];
    for (const path of await jsonFilesIn(recordings)) {
      let document: unknown;
      try {
        document = JSON.parse(await readFile(path, 'utf8'));
      } catch {
        // A receipt part that is not JSON is the other suite's business, not this one's.
        continue;
      }
      const found = keyMaterialIn(document);
      if (found !== undefined) offending.push(`${relative(repoRoot, path)}: ${found.path} — ${found.what}`);
    }
    expect(offending.join('\n')).toBe('');
  });
});

/** Every `<date>/anchor/` directory a recording published its packs into. */
async function anchorDirectories(): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await entriesOf(recordings)) {
    const candidate = join(recordings, entry, 'anchor');
    if (await isDirectory(candidate)) found.push(candidate);
  }
  return found.sort();
}

/** `<organization>/pack.json` under one anchor directory, parsed, by path. */
async function packsIn(directory: string): Promise<Array<[string, unknown]>> {
  const packs: Array<[string, unknown]> = [];
  for (const entry of await entriesOf(directory)) {
    const path = join(directory, entry, 'pack.json');
    try {
      packs.push([relative(repoRoot, path), JSON.parse(await readFile(path, 'utf8'))]);
    } catch {
      // A directory without a pack is not an anchor pack; `loadTrustAnchor` has the same rule.
    }
  }
  return packs;
}

async function jsonFilesIn(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await entriesOf(directory)) {
    const path = join(directory, entry);
    if (await isDirectory(path)) found.push(...(await jsonFilesIn(path)));
    else if (entry.endsWith('.json')) found.push(path);
  }
  return found.sort();
}

async function entriesOf(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch {
    return [];
  }
}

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
