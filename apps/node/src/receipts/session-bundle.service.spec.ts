import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directoryPolicySet, type PolicySet } from '@cohort-agent/boundary';
import { type ReceiptRecorder, ReceiptStore } from '@cohort-agent/receipts';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { NodeConfig } from '../config/node-config.js';
import { SessionBundleService } from './session-bundle.service.js';

/**
 * What `recordPolicySet` archives, from the directory shape a deployment actually hands it.
 *
 * The node mounts its policy set from a Kubernetes Secret, and a Secret volume is not a directory
 * of files — it is a directory of symlinks into `..data/<timestamp>/`, which the kubelet swings
 * atomically when the Secret changes. Everything the node itself does with the set opens a file by
 * name, so the link is transparent and the deployment worked; the archive listed the directory and
 * asked each entry whether it was a file, which a symlink is not, and copied nothing (SUP-1298).
 * The e2e suites all build their sets as real directories, so only a test laid out like the volume
 * can hold this.
 *
 * Since ADR-010 §2.2 a set is a value rather than a path — a generation the console applied lives
 * sealed on the state volume and in the node's memory — so the archive reads the bytes through the
 * set's own `files`. These cases therefore hold `directoryPolicySet`, which is the one reader of a
 * mounted set, and the regression they were written for is where it has always been.
 */
describe('the policy set a session bundle archives', () => {
  let bundleDir: string;
  let service: SessionBundleService;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const store = await ReceiptStore.open(await mkdtemp(join(tmpdir(), 'cohort-bundle-')), 'session-1', 'clinic');
    bundleDir = store.bundleDir;
    // Only the two things `recordPolicySet` reads: the organization it files the set under, and
    // the store it files it in. The rest of a node's configuration is another test's subject.
    service = new SessionBundleService({ organization: 'clinic' } as NodeConfig, { store } as ReceiptRecorder);
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  const archived = () => readdir(join(bundleDir, 'policies', 'clinic')).catch(() => [] as string[]);

  it('copies every file of a set that is a plain directory', async () => {
    const directory = await plainSet();

    await service.recordPolicySet(policySet(directory));

    expect((await archived()).sort()).toEqual(SET_FILES.map(([name]) => name).sort());
    expect(warn).not.toHaveBeenCalled();
  });

  it('follows the symlinks of a Secret-mounted set', async () => {
    const directory = await secretVolume();

    await service.recordPolicySet(policySet(directory));

    expect((await archived()).sort()).toEqual(SET_FILES.map(([name]) => name).sort());
    expect(await readFile(join(bundleDir, 'policies', 'clinic', 'policy-set.json'), 'utf8')).toBe(
      '{"organization":"clinic"}\n',
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('archives the files and not the machinery Kubernetes mounts them with', async () => {
    const directory = await secretVolume();

    await service.recordPolicySet(policySet(directory));

    // `..data` and `..<timestamp>` are how the volume is swung, not part of the set. The timestamp
    // directory holds the same bytes the links above it reach, and a bundle that carried both
    // would describe the set twice under a name no loader looks for.
    expect(await archived()).not.toContain('..data');
    expect(await readdir(join(bundleDir, 'policies'), { recursive: true })).not.toContain('clinic/..data');
  });

  it('reports a set it could copy nothing from as the failure it is', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cohort-policies-'));

    await service.recordPolicySet(policySet(directory));

    // A policy set is never empty, so an empty copy is not an empty set: it is this code failing
    // to read one, and the log has to say so rather than leave `verify` to report the absence of
    // every Cedar part with no cause for any of them.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`the policy set could not be archived in the session bundle: no file to copy from`),
    );
    expect(await archived()).toEqual([]);
  });

  /** A set as `policy-set sign` leaves it: the manifest, the signature, the schema, a policy. */
  const SET_FILES: readonly (readonly [string, string])[] = [
    ['policy-set.json', '{"organization":"clinic"}\n'],
    ['policy-set.sig', 'header..signature\n'],
    ['schema.cedarschema', 'namespace Cohort {}\n'],
    ['boundary.cedar', '@id("permit-run") permit (principal, action, resource);\n'],
    ['entities.json', '[]\n'],
  ];

  async function plainSet(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'cohort-policies-'));
    for (const [name, contents] of SET_FILES) await writeFile(join(directory, name), contents, 'utf8');
    return directory;
  }

  /**
   * The same set, laid out the way the kubelet lays out a Secret volume.
   *
   * The files live in a timestamped directory; `..data` is a symlink to it, and each file of the
   * set is a top-level symlink into `..data/`. Swapping the `..data` link is how an update becomes
   * visible to the workload all at once.
   */
  async function secretVolume(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'cohort-policies-'));
    const timestamped = '..2026_12_28_16_55_47.401283916';
    await mkdir(join(directory, timestamped));
    for (const [name, contents] of SET_FILES) {
      await writeFile(join(directory, timestamped, name), contents, 'utf8');
    }
    await symlink(timestamped, join(directory, '..data'));
    for (const [name] of SET_FILES) await symlink(join('..data', name), join(directory, name));
    return directory;
  }
});

/** Only the two fields the archive reads off a set; the rest is the boundary engine's business. */
/**
 * A set the archive reads through its own `files`, as every set does since
 * ADR-010 §2.2 — a generation the console applied has no directory at all.
 *
 * The Secret-volume discipline this suite is about now lives in
 * `directoryPolicySet`, which is what a *mounted* set is read through, so the
 * cases below still exercise the one reader a deployment uses.
 */
function policySet(directory: string): PolicySet {
  return { organization: 'clinic', directory, files: directoryPolicySet(directory) } as PolicySet;
}
