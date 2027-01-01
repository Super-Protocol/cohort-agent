import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directoryPolicySet, type PolicySet } from '@cohort-agent/boundary';
import { hexDigest, type IdentityDocument, identityHashOf, type VerifiedPeer } from '@cohort-agent/peer-attestation';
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

/**
 * The identity documents one part of a bundle carries, and whose claim each is
 * (SUP-1424).
 *
 * A node publishes its own document at `identity/<org>.json` and archives what it
 * saw *another* node serving as an observation of its own. The two used to share
 * that one name, and the recording stand is what it cost: the cohort was migrated
 * to listing `0.2.1` with the sponsor brought up first, so the sponsor handshook
 * the Clinic then running and kept publishing that deployment's document under the
 * session both were of, while the Clinic now serving published its own. Two hosts,
 * one name, different bytes — and `verify --from <the five hostnames>` refused the
 * bundle at assembly rather than reporting anything about the session.
 */
describe('the identity documents a session bundle archives', () => {
  const PEERS = [{ organization: 'clinic', hostname: 'cohort-rec-clinic.conf-apps.superprotocol.dev' }];

  let bundleDir: string;
  let service: SessionBundleService;

  beforeEach(async () => {
    const store = await ReceiptStore.open(await mkdtemp(join(tmpdir(), 'cohort-bundle-')), 's-cohort', 'pharma');
    bundleDir = store.bundleDir;
    service = new SessionBundleService(
      { organization: 'pharma', trust: { peers: PEERS } } as unknown as NodeConfig,
      { store } as ReceiptRecorder,
    );
  });

  /** One deployment of the Clinic, as its gate serves the document. */
  const clinicIdentity = (evidenceDigest: string, issuedAt: string): IdentityDocument =>
    ({
      version: '1',
      hostname: PEERS[0]?.hostname,
      evidenceDigest,
      issuedAt,
      keys: { receipt: { kid: `receipt-${evidenceDigest}` } },
      signature: `signature-of-${evidenceDigest}`,
    }) as unknown as IdentityDocument;

  const observe = async (identity: IdentityDocument): Promise<void> => {
    await service.recordPeer({
      hostname: PEERS[0]?.hostname,
      identity,
      identityHash: await identityHashOf(identity),
      evidenceBundleJson: `{"digest":"${identity.evidenceDigest}"}`,
      tlsLeafPem: `-----BEGIN CERTIFICATE-----\n${identity.evidenceDigest}\n-----END CERTIFICATE-----\n`,
    } as unknown as VerifiedPeer);
  };

  const observations = () => readdir(join(bundleDir, 'identity', 'observed')).catch(() => [] as string[]);

  it('keeps a peer’s document out of the name that peer publishes its own under', async () => {
    const identity = clinicIdentity('1cca0e0501fc1d50', '2026-12-31T21:47:21.000Z');

    await observe(identity);

    // Nothing at `identity/clinic.json`: that is where the Clinic publishes its
    // own, and its part of the merged bundle is the only part that may write it.
    expect(await readdir(join(bundleDir, 'identity'))).toEqual(['observed']);
    expect(await observations()).toEqual([`clinic-${hexDigest(await identityHashOf(identity)).slice(0, 12)}.json`]);
  });

  it('carries both observations when a session saw the peer redeployed', async () => {
    await observe(clinicIdentity('1cca0e0501fc1d50', '2026-12-31T21:47:21.000Z'));
    await observe(clinicIdentity('6bb70cdfa0272123', '2026-12-31T22:42:27.000Z'));

    // Two documents served on one hostname is a fact about the session, not a
    // conflict to resolve: a later observation does not contain an earlier one, so
    // it cannot replace it, and under one name the second would have been an
    // append-only violation the node could only log.
    expect(await observations()).toHaveLength(2);
  });

  it('files the caller a responder served under the same rule', async () => {
    const identity = clinicIdentity('6bb70cdfa0272123', '2026-12-31T22:42:27.000Z');

    await service.recordCallerIdentity(PEERS[0]?.hostname ?? '', identity);

    expect(await observations()).toEqual([`clinic-${hexDigest(await identityHashOf(identity)).slice(0, 12)}.json`]);
  });
});
