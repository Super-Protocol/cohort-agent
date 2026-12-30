import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_FILE } from '@cohort-agent/receipts';

import { loadTrustAnchor, type TrustAnchor } from '../../verify/anchor.js';
import { isDirectory } from '../../verify/bundle.js';

/**
 * The receipt bundles committed under `recordings/`, and the anchor each is held to.
 *
 * Two suites run over them — `recordings.spec.ts` asks whether they still verify,
 * `camera-form.spec.ts` asks whether the frame of that verdict fits the camera — and both have to
 * find the same bundles and pin them to the same roots. Finding them twice is how one suite ends up
 * silently checking fewer recordings than the other.
 */

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
export const recordings = join(repoRoot, 'recordings');

/** Every directory under `recordings/` that holds a bundle manifest, at either nesting level. */
export async function recordedBundles(): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await entriesOf(dir);
    if (entries.length === 0) return;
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

/**
 * The trust anchor one recording is held to.
 *
 * A recording is held to what the repository published about the clouds it ran on. The committed
 * `policies/` carries the officer keys and no roots — roots are pinned per cloud at deploy time —
 * so a recording commits the deployed packs beside it as `anchor/`, and a recording without one
 * comes out INCOMPLETE rather than quietly VERIFIED.
 */
export async function anchorOf(bundle: string): Promise<TrustAnchor> {
  const beside = join(bundle, '..', 'anchor');
  return loadTrustAnchor((await isDirectory(beside)) ? beside : join(repoRoot, 'policies'));
}

/** The entries of a directory, or none when there is no such directory. */
export async function entriesOf(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch {
    return [];
  }
}
