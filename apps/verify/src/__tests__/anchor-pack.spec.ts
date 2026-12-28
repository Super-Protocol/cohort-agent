import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { anchorPackFrom, keyMaterialIn, loadTrustAnchor, TrustAnchorError } from '../verify/anchor.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const policies = join(repoRoot, 'policies');

/**
 * What an anchor pack may carry (SUP-1295).
 *
 * A recording commits the deployed packs beside its bundle so a sceptic has the per-cloud roots
 * the committed templates cannot carry (`recordings/<date>/anchor/<organization>/pack.json`,
 * SUP-1252). A deployed pack with a model dependency carries `trust.model`, and that section holds
 * the Confidential Router API key — one per deployment, minted by a human, travelling in the pack
 * and nowhere else (architecture 1, ADR-004 item 6). The anchor reads three parts of a pack and
 * `trust.model` is not one of them, so a pack committed verbatim would publish a live credential
 * that nothing in the tool would ever mention.
 *
 * Hence the refusal, by name: the loader stops a key from being read as an anchor, the recordings
 * gate stops one from landing by PR, and `anchorPackFrom` is the one transformation between a
 * deployed pack and a publishable one.
 */
describe('an anchor pack', () => {
  const temporary: string[] = [];

  afterEach(async () => {
    for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
  });

  /** An anchor directory holding one organization's pack. */
  const anchorOf = async (organization: string, pack: unknown): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'cohort-anchor-pack-'));
    temporary.push(directory);
    await mkdir(join(directory, organization), { recursive: true });
    await writeFile(join(directory, organization, 'pack.json'), JSON.stringify(pack, null, 2), 'utf8');
    return directory;
  };

  const committedPack = async (organization: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(join(policies, organization, 'pack.json'), 'utf8')) as Record<string, unknown>;

  describe('the committed templates', () => {
    it('are all fit to publish', async () => {
      const organizations = (await readdir(policies, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      expect(organizations.length).toBeGreaterThan(0);

      for (const organization of organizations) {
        expect(keyMaterialIn(await committedPack(organization)), organization).toBeUndefined();
      }
    });

    it('still load as an anchor', async () => {
      const anchor = await loadTrustAnchor(policies);
      expect(anchor.organizations.size).toBeGreaterThan(0);
    });
  });

  describe('what it refuses', () => {
    it('names trust.model rather than reading past it', async () => {
      const pack = await committedPack('clinic');
      const trust = pack.trust as Record<string, unknown>;
      trust.model = {
        basePath: '/v1',
        name: 'qwen/qwen3-coder-next',
        apiKey: 'sk-a-live-router-key',
        sampling: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 512 },
      };

      const directory = await anchorOf('clinic', pack);
      await expect(loadTrustAnchor(directory)).rejects.toThrow(TrustAnchorError);
      // The message has to be actionable by whoever committed it: the field, what it is, and the
      // rule. The key itself is never echoed.
      const message = await loadTrustAnchor(directory).then(
        () => '',
        (cause: unknown) => (cause as Error).message,
      );
      expect(message).toContain('carries trust.model');
      expect(message).toContain('Confidential Router API key');
      expect(message).toContain('the deployed pack minus trust.model');
      expect(message).not.toContain('sk-a-live-router-key');
    });

    it('names a credential by its path wherever it is nested', async () => {
      const pack = await committedPack('lab-a');
      (pack.trust as Record<string, unknown>).registry = { url: 'https://example.test', accessToken: 'shhh' };

      await expect(loadTrustAnchor(await anchorOf('lab-a', pack))).rejects.toThrow(/trust\.registry\.accessToken/);
    });

    it('names a credential inside an array element', async () => {
      const pack = await committedPack('lab-a');
      const peers = (pack.trust as { peers: Array<Record<string, unknown>> }).peers;
      expect(peers.length).toBeGreaterThan(0);
      peers[0] = { ...peers[0], apiKey: 'shhh' };

      await expect(loadTrustAnchor(await anchorOf('lab-a', pack))).rejects.toThrow(/trust\.peers\[0\]\.apiKey/);
    });

    it('names a private member of the officer key', async () => {
      const pack = await committedPack('pharma');
      (pack.officer as { jwk: Record<string, unknown> }).jwk.d = 'the-private-scalar';

      await expect(loadTrustAnchor(await anchorOf('pharma', pack))).rejects.toThrow(/officer\.jwk\.d/);
    });
  });

  describe('anchorPackFrom', () => {
    it('is the deployed pack minus trust.model, and loads', async () => {
      const deployed = await committedPack('clinic');
      (deployed.trust as Record<string, unknown>).model = { basePath: '/v1', name: 'm', apiKey: 'k', sampling: {} };

      const published = anchorPackFrom(deployed) as { trust: Record<string, unknown>; trustSignature: string };
      expect(published.trust.model).toBeUndefined();
      // Everything else survives: the roots a recording is anchored to are the whole point, and the
      // peers, approved digests and boundary are what the deployed pack said about itself.
      for (const key of ['organization', 'roots', 'peers', 'approvedDigests', 'boundary']) {
        expect(published.trust[key], key).toBeDefined();
      }
      expect(published.trustSignature).toBe(deployed.trustSignature);

      const anchor = await loadTrustAnchor(await anchorOf('clinic', published));
      expect(anchor.organizations.get('clinic')?.officer.kid).toBe((deployed.officer as { kid: string }).kid);
    });

    it('leaves the pack it was given alone', async () => {
      const deployed = await committedPack('clinic');
      (deployed.trust as Record<string, unknown>).model = { apiKey: 'k' };

      anchorPackFrom(deployed);
      expect((deployed.trust as Record<string, unknown>).model).toBeDefined();
    });

    it('refuses rather than returns a pack whose credential is somewhere else', async () => {
      const deployed = await committedPack('clinic');
      (deployed.trust as Record<string, unknown>).boundary = {
        ...(deployed.trust as { boundary: object }).boundary,
        secret: 's',
      };

      expect(() => anchorPackFrom(deployed)).toThrow(/trust\.boundary\.secret/);
    });
  });
});
