import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { describe, expect, it } from 'vitest';

import { BUNDLE, Bundle } from '../verify/bundle.js';

/**
 * Which copy of a node's Deployment Evidence a bundle is read for (SUP-1453).
 *
 * A node that **called** another archives what it pinned at
 * `evidence/<org>.bundle.json`; a node that **served** one archives what its gate
 * pinned as an observation named by the digest of the bytes. Two names rather than
 * one because the platform re-signs a deployment's evidence every 60 s, so two
 * parts that pinned one organization minutes apart carry different bytes of one
 * claim — under a single name `assembleBundle` refuses the merge and step 1 fails
 * a session in which nothing went wrong.
 *
 * So a bundle may carry one, the other, or several of the second, and which one the
 * steps are handed is a decision worth pinning rather than a property of how a
 * directory happens to be listed.
 */
describe('the Deployment Evidence a bundle is read for', () => {
  const CLINIC = 'cohort-rec-clinic.conf-apps.superprotocol.dev';

  /** One generation of the Clinic's evidence, as its host serves it. */
  const clinic = (issuedAt: string): Record<string, unknown> => ({
    version: '1',
    kind: 'DeploymentEvidence',
    hostname: CLINIC,
    issuedAt,
  });

  const bundleOf = async (files: Record<string, unknown>): Promise<Bundle> => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-evidence-keys-'));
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
   * The two pairs of names, spelled by the layout rather than by hand.
   *
   * `session-bundle.service.ts` builds the observation path itself — it cannot
   * import this tool — so this is where the spellings are held to each other.
   */
  it('names an observation by the node and the digest of the bytes observed', () => {
    expect(BUNDLE.observedEvidenceBundle('clinic', '1cca0e0501fc')).toBe(
      'evidence/observed/clinic-1cca0e0501fc.bundle.json',
    );
    expect(BUNDLE.observedEvidenceTlsLeaf('clinic', '1cca0e0501fc')).toBe(
      'evidence/observed/clinic-1cca0e0501fc.tls-leaf.pem',
    );
    expect(BUNDLE.evidenceBundle('clinic')).toBe('evidence/clinic.bundle.json');
    expect(BUNDLE.evidenceTlsLeaf('clinic')).toBe('evidence/clinic.tls-leaf.pem');
  });

  it('reads the copy the node that called it archived, where a part carries one', async () => {
    const bundle = await bundleOf({
      [BUNDLE.evidenceBundle('clinic')]: clinic('2026-12-31T22:42:27.000Z'),
      [BUNDLE.observedEvidenceBundle('clinic', '1cca0e0501fc')]: clinic('2026-12-31T21:47:21.000Z'),
    });

    expect(bundle.evidenceKeysOf('clinic')).toEqual({
      bundle: BUNDLE.evidenceBundle('clinic'),
      leaf: BUNDLE.evidenceTlsLeaf('clinic'),
    });
  });

  it('reads the latest observation where nobody called that node at all', async () => {
    // Digest order is the reverse of time order here, which is the whole point: the
    // names are hashes and say nothing about when. A responder archives one
    // observation per generation its session saw, and the one worth reading is the
    // one the host was serving last.
    const bundle = await bundleOf({
      [BUNDLE.observedEvidenceBundle('clinic', 'ffff00000000')]: clinic('2026-12-31T21:47:21.000Z'),
      [BUNDLE.observedEvidenceBundle('clinic', '0000ffffffff')]: clinic('2026-12-31T22:42:27.000Z'),
    });

    expect(bundle.observedEvidence('clinic')).toHaveLength(2);
    // The leaf comes from the same stem and is never resolved on its own: a bundle
    // and a leaf from two different observations would be a pair nothing served.
    expect(bundle.evidenceKeysOf('clinic')).toEqual({
      bundle: BUNDLE.observedEvidenceBundle('clinic', '0000ffffffff'),
      leaf: BUNDLE.observedEvidenceTlsLeaf('clinic', '0000ffffffff'),
    });
  });

  it('names the files a reader would look for when the bundle carries neither', async () => {
    const bundle = await bundleOf({});

    // So a step reporting "not in the bundle" names `evidence/<org>.bundle.json` —
    // what a reader opens the directory expecting — rather than a path nothing wrote.
    expect(bundle.evidenceKeysOf('clinic')).toEqual({
      bundle: BUNDLE.evidenceBundle('clinic'),
      leaf: BUNDLE.evidenceTlsLeaf('clinic'),
    });
  });
});
