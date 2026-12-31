import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CLINIC_PROPOSAL,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  startIdentityProvider,
} from '@cohort-agent/node/testing';
import { hashTree, MANIFEST_FILE } from '@cohort-agent/receipts';
import type { PeersApplied } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * `verify` over a session whose peer list an officer changed (ADR-010 §4.4,
 * SUP-1381).
 *
 * The argument of ADR-001 item 4 is that roots and approved digests have no
 * runtime way in, and a trust section signed by the node's own key would be
 * exactly that way in. What makes an applied section different is the same thing
 * that makes an applied policy set different (§2.5 step 5a): an unbroken chain of
 * records back to the section the **published** officer key signed, each record
 * signed by a key the deployment publishes in `identity.json` and each naming the
 * role, the opaque subject hash and the issuer that authorized it.
 *
 * So the suite checks both directions. A bundle whose digest decisions were taken
 * under a generation the console applied verifies, and says so in words that do
 * not claim the officer signed it. A bundle whose chain has been taken out, or
 * whose origin is a section this organization's officer did not sign, FAILS — not
 * "not proven", because a section with no chain behind it is not a section this
 * node ever verified against.
 */
describe('verify over a peer list an officer applied', () => {
  const SESSION_ID = 's-cohort-applied-trust';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  let applied: PeersApplied;

  const stepOf = (id: StepId) => report.steps.find((step) => step.id === id);
  const linesOf = (id: StepId) => stepOf(id)?.findings.map((finding) => finding.line) ?? [];

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { 'lab-a': idp.pack },
      oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
      stateDirectories: { 'lab-a': await mkdtemp(join(tmpdir(), 'cohort-state-lab-a-')) },
      stateKeys: { 'lab-a': randomBytes(32).toString('base64') },
      sessionId: SESSION_ID,
      signedReceipts: true,
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');

    // The laboratory's officer approves the version the Clinic is actually running
    // as a release of its own, through the console, with a real token. The pack
    // already approves that digest under `v0.1.0`; this is the step a real officer
    // takes when a peer publishes a new build, and from here on the digest decision
    // this session records was taken under a generation **this node signed**.
    const response = await fetch(`${lab.nodeOrigin}/internal/console/peers/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'a.officer' })}`,
      },
      body: JSON.stringify({
        baseGeneration: 0,
        approve: {
          hostname: clinic.hostname,
          cloudBuild: 'api-6d36444',
          listingVersion: 'v0.2.0',
          digest: clinic.fake.evidenceDigestHex,
        },
        reason: 'the Clinic published 0.2.0 and its evidence was inspected',
      }),
    });
    expect(response.status).toBe(200);
    applied = (await response.json()) as PeersApplied;

    // And a handshake under it, so the session's own receipts carry a digest
    // decision taken against the applied generation.
    const decision = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: CLINIC_PROPOSAL,
    });
    expect(decision.outcome).toBe('ADMITTED');

    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-trust-'));
    for (const peer of [clinic, lab]) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }
    anchor = await loadTrustAnchor(anchorDir);
    report = await verifyBundle(bundleDir, { anchor });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  it('carries the applied generation beside the section its officer signed', async () => {
    const document = JSON.parse(
      await readFile(join(bundleDir, 'trust', `lab-a.applied-trust-g${applied.generation}.json`), 'utf8'),
    ) as { generation: number; trustHash: string };

    expect(document.generation).toBe(applied.generation);
    expect(document.trustHash).toBe(applied.trustHash);
    // The officer's own section is still there: it is what anchors the chain, and a
    // bundle that replaced it would be a bundle anchored by nothing.
    await expect(readFile(join(bundleDir, 'trust', 'lab-a.approved-digests.json'), 'utf8')).resolves.toContain(
      '"trustSignature"',
    );
  });

  it('verifies the digest decisions against the generation in force, and says who applied it', () => {
    const lines = linesOf('evidence');

    expect(lines.some((line) => line.includes(`trust of lab-a at generation ${applied.generation}`))).toBe(true);
    const line = lines.find((entry) => entry.includes('applied through the console by an officer')) ?? '';
    expect(line).toContain('authorized by');
    expect(line).toContain('identity attested by the identity provider, not by hardware');
    // The wording ADR-010 §2.6 forbids, which this line is the one most tempted by.
    expect(line).not.toContain('the officer signed');
    expect(line).not.toContain('hardware-verified');
    /* The step, not the whole verdict: this run assembles one handshake, so the
       requester's own Deployment Evidence is not in the bundle and step 1 reports
       the part that is missing. What this suite is about is that **nothing fails**
       where the digest decisions are checked — which is where an applied section
       with no chain behind it would. */
    expect(stepOf('evidence')?.status, renderText(report, { verbose: true })).not.toBe('failed');
    expect(report.verdict, renderText(report, { verbose: true })).not.toBe('FAILED');
  });

  it('says the identity provider is not attested where the pack pins no evidence for it', () => {
    const notProven = stepOf('evidence')?.findings.filter((finding) => finding.status === 'not-proven') ?? [];

    expect(notProven.some((finding) => finding.line.includes('identity provider'))).toBe(true);
  });

  it('fails a section signed by the signing key with no chain behind it', async () => {
    const forged = await forgeryOf('cohort-verify-trust-forged-', async (dir) => {
      const path = join(dir, 'trust', `lab-a.applied-trust-g${applied.generation}.json`);
      const document = JSON.parse(await readFile(path, 'utf8')) as { records: unknown[] };
      // Everything else about this bundle is genuine: the section really was signed
      // by a key `identity.json` really publishes. What is gone is the chain — the
      // one thing that tells a section this node verified against from a section
      // somebody signed with its key.
      document.records = [];
      await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    });

    expect(forged.step?.status).toBe('failed');
    expect(
      forged.step?.findings.some((finding) => finding.line.includes('no chain of applied trust records')),
      renderText(forged.report, { verbose: true }),
    ).toBe(true);
  }, 60_000);

  it('fails a chain whose origin is not the section this organization’s officer signed', async () => {
    const forged = await forgeryOf('cohort-verify-trust-reanchored-', async (dir) => {
      const path = join(dir, 'trust', `lab-a.applied-trust-g${applied.generation}.json`);
      const document = JSON.parse(await readFile(path, 'utf8')) as {
        records: { record: { trustHash: string } }[];
      };
      // A chain that starts somewhere else. Its records still verify with the keys
      // the document publishes; its origin is no longer the section the officer the
      // repository publishes ever signed.
      (document.records[0] as { record: { trustHash: string } }).record.trustHash = `sha256/${'z'.repeat(43)}`;
      await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    });

    expect(forged.step?.status).toBe('failed');
    expect(
      forged.step?.findings.some((finding) => finding.line.includes('the officer-signed section of lab-a is')),
      renderText(forged.report, { verbose: true }),
    ).toBe(true);
  }, 60_000);

  it('fails a section that does not canonicalise to the hash its own chain records', async () => {
    const forged = await forgeryOf('cohort-verify-trust-widened-', async (dir) => {
      const path = join(dir, 'trust', `lab-a.applied-trust-g${applied.generation}.json`);
      const document = JSON.parse(await readFile(path, 'utf8')) as {
        trust: { approvedDigests: unknown[] };
      };
      // One more approved version, inserted into the section after it was signed —
      // the edit a host operator with a copy of the bundle would make.
      document.trust.approvedDigests.push({
        hostname: 'lab-d.conf-apps.superprotocol.dev',
        cloudBuild: 'api-6d36444',
        listingVersion: 'v0.2.0',
        digest: 'f'.repeat(64),
      });
      await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    });

    expect(forged.step?.status).toBe('failed');
    expect(
      forged.step?.findings.some((finding) => finding.line.includes('canonicalises to')),
      renderText(forged.report, { verbose: true }),
    ).toBe(true);
  }, 60_000);

  it('fails an applied section with no identity document to check its records against', async () => {
    const forged = await forgeryOf('cohort-verify-trust-keyless-', async (dir) => {
      await rm(join(dir, 'identity', 'lab-a.json'));
    });

    expect(forged.step?.status).toBe('failed');
    expect(
      forged.step?.findings.some((finding) => finding.line.includes('is not in the bundle')),
      renderText(forged.report, { verbose: true }),
    ).toBe(true);
  }, 60_000);

  /** A copy of the bundle with one edit, re-hashed so step 1 is not what notices it. */
  async function forgeryOf(prefix: string, edit: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    await mkdir(dir, { recursive: true });
    await cp(bundleDir, dir, { recursive: true });
    await edit(dir);
    await rehash(dir);
    const forgedReport = await verifyBundle(dir, { anchor });
    return { report: forgedReport, step: forgedReport.steps.find((step) => step.id === 'evidence') };
  }
});

function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}

/** Re-hash the whole directory into the manifest, so step 1 is not what notices an edit. */
async function rehash(dir: string): Promise<void> {
  const path = join(dir, MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  manifest.files = await hashTree(dir);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}
