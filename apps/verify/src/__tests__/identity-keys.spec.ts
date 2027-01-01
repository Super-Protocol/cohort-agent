import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { describe, expect, it } from 'vitest';

import { BUNDLE, Bundle } from '../verify/bundle.js';

/**
 * Which copy of a node's identity document a bundle is read for (SUP-1424).
 *
 * A node publishes its own at `identity/<org>.json` and nobody else writes it; what
 * another node saw served on that hostname is an observation of its own, named by
 * the digest of the document observed. So a bundle may carry one, the other, or
 * several of the second — and which one the steps are handed is a decision worth
 * pinning rather than a property of how a directory happens to be listed.
 */
describe('the identity document a bundle is read for', () => {
  const CLINIC = 'cohort-rec-clinic.conf-apps.superprotocol.dev';

  /** One deployment of the Clinic, as its gate serves the document. */
  const clinic = (evidenceDigest: string, issuedAt: string): Record<string, unknown> => ({
    version: '1',
    hostname: CLINIC,
    evidenceDigest,
    issuedAt,
  });

  const bundleOf = async (files: Record<string, unknown>): Promise<Bundle> => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-identity-keys-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ sessionId: 's-cohort', participants: ['clinic'], files: {} }),
      'utf8',
    );
    for (const [key, document] of Object.entries(files)) {
      const path = join(dir, ...key.split('/'));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    }
    return await Bundle.open(dir);
  };

  /**
   * The two names, spelled by the layout rather than by hand.
   *
   * `session-bundle.service.ts` builds the observation path itself — it cannot
   * import this tool — so this is where the two spellings are held to each other.
   */
  it('names an observation by the node and the digest of what was observed', () => {
    expect(BUNDLE.observedIdentity('clinic', '1cca0e0501fc')).toBe('identity/observed/clinic-1cca0e0501fc.json');
    expect(BUNDLE.identity('clinic')).toBe('identity/clinic.json');
  });

  it('reads the node’s own document where its part is in the directory', async () => {
    const bundle = await bundleOf({
      [BUNDLE.identity('clinic')]: clinic('6bb70cdf', '2026-12-31T22:42:27.000Z'),
      [BUNDLE.observedIdentity('clinic', '1cca0e0501fc')]: clinic('1cca0e05', '2026-12-31T21:47:21.000Z'),
    });

    // The document its spans are to be checked against is the one it published,
    // never a peer's record of a moment — and in a bundle assembled from every
    // participant the publisher's own is always there beside the observation.
    expect(bundle.identityKeyOf('clinic')).toBe(BUNDLE.identity('clinic'));
  });

  it('reads the latest observation in a part exported from one deployment', async () => {
    // Digest order is the reverse of time order here, which is the whole point: the
    // names are hashes and say nothing about when. A sponsor's own part carries an
    // observation per Clinic deployment its session saw, and the one worth reading
    // is the deployment that was serving last.
    const bundle = await bundleOf({
      [BUNDLE.observedIdentity('clinic', 'ffff00000000')]: clinic('1cca0e05', '2026-12-31T21:47:21.000Z'),
      [BUNDLE.observedIdentity('clinic', '0000ffffffff')]: clinic('6bb70cdf', '2026-12-31T22:42:27.000Z'),
    });

    expect(bundle.observedIdentities('clinic')).toHaveLength(2);
    expect(bundle.identityKeyOf('clinic')).toBe(BUNDLE.observedIdentity('clinic', '0000ffffffff'));
  });

  it('names the file a reader would look for when the bundle carries neither', async () => {
    const bundle = await bundleOf({});

    // So a step reporting "not in the bundle" names `identity/<org>.json` — what a
    // reader opens the directory expecting — rather than a path nothing wrote.
    expect(bundle.identityKeyOf('clinic')).toBe(BUNDLE.identity('clinic'));
  });
});
