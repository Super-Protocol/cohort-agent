import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { canonicalSchemaText } from '../cedar-schema.js';
import { loadPolicySet, meaningHash, readPolicies, verifyPolicySet } from '../policy-set.js';
import { ORGANIZATIONS, type Organization, policiesDir, readPack } from './fixtures.js';

function copyOf(organization: Organization): string {
  const directory = mkdtempSync(join(tmpdir(), `cohort-policies-${organization}-`));
  cpSync(join(policiesDir, organization), directory, { recursive: true });
  return directory;
}

async function load(organization: Organization, directory = join(policiesDir, organization)) {
  const pack = readPack(organization);
  return await verifyPolicySet(await loadPolicySet({ organization, directory }), pack.officer);
}

/** Rewrite `files[].sha256` so the manifest describes the files on disk again. */
function refreshManifestDigests(directory: string): void {
  const path = join(directory, 'policy-set.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { files: { path: string; sha256: string }[] };
  for (const file of manifest.files) {
    const bytes = readFileSync(join(directory, file.path));
    file.sha256 = `sha256/${createHash('sha256').update(bytes).digest('base64url')}`;
  }
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

describe('the committed policy sets', () => {
  it.each(ORGANIZATIONS)('%s loads and its officer signature verifies', async (organization) => {
    const set = await load(organization);
    expect(set.manifest.organization).toBe(organization);
    expect(set.signerKid).toBe(readPack(organization).officer.kid);
    expect(set.policies.map((policy) => policy.id)).toEqual([
      'clinic-aggregates',
      'clinic-no-free-text',
      'clinic-no-raw-records',
      'clinic-psi-run',
      'within-passport-ceiling',
      'within-passport-floor',
    ]);
  });

  it.each(ORGANIZATIONS)('%s carries a byte-identical copy of the canonical Cohort schema', (organization) => {
    expect(readFileSync(join(policiesDir, organization, 'schema.cedarschema'), 'utf8')).toBe(canonicalSchemaText());
  });

  it('gives the organizations with identical boundaries the same meaning hash', async () => {
    // Pharma, the Clinic, Lab A and Lab C all admit from a sample of 10. Lab C's
    // deployment is the patched listing version, not a different boundary: its
    // policies are honest, and the meaning hash says so.
    const [pharma, clinic, labA, labC] = await Promise.all([
      load('pharma'),
      load('clinic'),
      load('lab-a'),
      load('lab-c'),
    ]);
    expect(clinic.hash).toBe(pharma.hash);
    expect(labA.hash).toBe(pharma.hash);
    expect(labC.hash).toBe(labA.hash);
  });

  it('gives Lab B a different meaning hash, because its floor is a different boundary', async () => {
    const [labA, labB] = await Promise.all([load('lab-a'), load('lab-b')]);
    expect(labB.hash).not.toBe(labA.hash);
  });

  it('does not move the meaning hash when a policy file is reformatted', async () => {
    const directory = copyOf('clinic');
    const path = join(directory, 'boundary.cedar');
    const reformatted = readFileSync(path, 'utf8')
      .replace(/^\/\/.*$/gm, '// a privacy officer rewrote every comment')
      .replace(/\n\n/g, '\n\n\n')
      .replace(/\n/g, '\r\n');
    writeFileSync(path, reformatted, 'utf8');

    // The file manifest covers the bytes and therefore no longer matches, which
    // is the officer's cue to read and re-approve. The *meaning* has not moved,
    // and that is what travels in handshakes and receipts.
    await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(/boundary\.cedar: on disk as/);

    const committed = await load('clinic');
    expect(
      await meaningHash({
        schemaText: canonicalSchemaText(),
        policies: readPolicies(dirname(path)),
        cedarLangVersion: committed.cedarLangVersion,
      }),
    ).toBe(committed.hash);
  });

  describe('the two-hash scheme', () => {
    it('refuses a changed policy whose file digests were fixed up', async () => {
      // The realistic attack: edit a policy, recompute `files[].sha256` so the
      // manifest describes the files on disk, and hope nobody recomputes what
      // the policies now *mean*. The meaning hash is what catches it, and it is
      // under the officer's signature, so fixing it up too needs the officer key.
      const directory = copyOf('lab-b');
      const path = join(directory, 'boundary.cedar');
      writeFileSync(path, readFileSync(path, 'utf8').replace('>= 50', '>= 1'), 'utf8');
      refreshManifestDigests(directory);

      await expect(loadPolicySet({ organization: 'lab-b', directory })).rejects.toThrow(
        /is not the meaning of these policies/,
      );
    });

    it('refuses a changed policy whose meaning hash was fixed up as well, because the officer did not sign it', async () => {
      const directory = copyOf('lab-b');
      const path = join(directory, 'boundary.cedar');
      writeFileSync(path, readFileSync(path, 'utf8').replace('>= 50', '>= 1'), 'utf8');
      refreshManifestDigests(directory);

      const manifestPath = join(directory, 'policy-set.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.meaningHash = await meaningHash({
        schemaText: canonicalSchemaText(),
        policies: readPolicies(dirname(path)),
        cedarLangVersion: '4.7',
      });
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      // Now the set loads: it is internally consistent. The signature is the
      // only thing left between a tampered boundary and the engine.
      const unverified = await loadPolicySet({ organization: 'lab-b', directory });
      expect(unverified.hash).toBe(manifest.meaningHash);
      await expect(verifyPolicySet(unverified, readPack('lab-b').officer)).rejects.toThrow(
        /covers a different policy-set.json/,
      );
    });

    it('refuses a set approved against another Cedar language version', async () => {
      const directory = copyOf('clinic');
      const manifestPath = join(directory, 'policy-set.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.cedarLangVersion = '4.6';
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(
        /approved against Cedar language 4\.6, the engine speaks/,
      );
    });

    it('refuses a set approved against another AuthZEN mapping version', async () => {
      // The mapping decides what an action name and an entity type mean, so a
      // set approved against a different table was approved for different
      // requests (ADR-003 item 3).
      const directory = copyOf('clinic');
      const manifestPath = join(directory, 'policy-set.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.mappingVersion = 2;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(
        /approved against AuthZEN mapping version 2/,
      );
    });
  });

  it('refuses a manifest the officer did not sign', async () => {
    const directory = copyOf('clinic');
    const manifestPath = join(directory, 'policy-set.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.approvedBy = 'somebody else';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const set = await loadPolicySet({ organization: 'clinic', directory });
    await expect(verifyPolicySet(set, readPack('clinic').officer)).rejects.toThrow(
      /covers a different policy-set.json/,
    );
  });

  it("refuses a signature made with another organization's officer key", async () => {
    const set = await loadPolicySet({ organization: 'clinic', directory: join(policiesDir, 'clinic') });
    await expect(verifyPolicySet(set, readPack('lab-b').officer)).rejects.toThrow(/does not verify/);
  });

  it('refuses a policy file that the manifest does not list', async () => {
    const directory = copyOf('clinic');
    writeFileSync(
      join(directory, 'extra.cedar'),
      '@id("quietly-added")\n@summary("Allow everything.")\npermit (principal, action, resource);\n',
      'utf8',
    );
    await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(
      /extra\.cedar: on disk and not listed/,
    );
  });

  it('refuses a policy without an @summary annotation, because the dashboard renders that line', async () => {
    const directory = copyOf('clinic');
    writeFileSync(join(directory, 'extra.cedar'), '@id("no-prose")\npermit (principal, action, resource);\n', 'utf8');
    await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(/no @summary/);
  });

  it('reads the summary and the effect of every committed policy, which is what a card shows', async () => {
    const set = await loadPolicySet({ organization: 'clinic', directory: join(policiesDir, 'clinic') });
    expect(set.policies.map((policy) => policy.effect)).toEqual([
      'permit',
      'forbid',
      'forbid',
      'permit',
      'forbid',
      'forbid',
    ]);
    expect(set.policies.find((policy) => policy.id === 'clinic-no-raw-records')?.summary).toBe(
      'Never release a raw record.',
    );
    for (const policy of set.policies) expect(policy.summary).not.toBe('');
  });

  it('refuses a policy without an @id annotation, because the id is what the receipt names', async () => {
    const directory = copyOf('clinic');
    const path = join(directory, 'boundary.cedar');
    writeFileSync(
      path,
      `${readFileSync(path, 'utf8')}\npermit (principal, action, resource) when { context.freeText };\n`,
      'utf8',
    );
    await expect(loadPolicySet({ organization: 'clinic', directory })).rejects.toThrow(/without an @id/);
  });
});
