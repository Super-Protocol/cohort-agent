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
  /**
   * A session opened **after** the apply — the case SUP-1452 is about.
   *
   * The bootstrap session above was already open when the officer applied, so both
   * generations reached its bundle as they were recorded. This one is opened by a
   * hello that carries its id, which is what a console-started act and a mid-arc
   * leg do, and through `0.2.4` such a session's bundle carried the officer pack's
   * trust section and nothing else.
   *
   * `s-<ULID>`, because that is what a node mints and what the gate forwards: an
   * id of any other shape is dropped as a filing hint and the responder files
   * under its own session (`sessionIdSchema`, `requesterSessionIdOf`).
   */
  const AFTER_SESSION_ID = 's-01JQ0000000000000000000000';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let bundleDir: string;
  let afterDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  let afterReport: VerifyReport;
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

    // And the same exchange again under a session opened after the apply, which
    // makes both nodes open a store of their own for it: the responder files under
    // the requester's id, so Laboratory A's half of this session is a bundle whose
    // every document was replayed into it rather than written while it was open.
    const after = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      // A proposal of its own, so this is a second exchange and not the first one
      // answered again: the responder opens a store for the session a hello names,
      // and a hello nothing new is asked in never goes out.
      proposal: { ...CLINIC_PROPOSAL, minSampleSize: 12 },
      requesterSessionId: AFTER_SESSION_ID,
    });
    expect(after.outcome).toBe('ADMITTED');

    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    afterDir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-after-'));
    const assembledAfter = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: AFTER_SESSION_ID,
      out: afterDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembledAfter.problems).toEqual([]);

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
    afterReport = await verifyBundle(afterDir, { anchor });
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

    // And the chain on its own path, which is what says a generation was in force
    // at all (SUP-1452): the section above is one generation's, and a bundle it
    // was left out of would otherwise read as a bundle of a deployment that
    // applied nothing.
    const chain = JSON.parse(await readFile(join(bundleDir, 'trust', 'lab-a.provenance.json'), 'utf8')) as {
      records: { record: { generation: number } }[];
    };
    expect(chain.records.map((signed) => signed.record.generation)).toEqual([...Array(applied.generation + 1).keys()]);
  });

  /**
   * The session opened after the apply — the defect, and the fix (SUP-1452).
   *
   * Nothing about this session was written while the officer was applying:
   * Laboratory A's store for it was created by the hello that carried its id,
   * minutes later, and every node-level document in its bundle was replayed into
   * it by the session registry. Through `0.2.4` the applied generation and its
   * chain were not among them, so `verify` read a bundle whose digest decisions
   * were taken under generation 1 and checked them against the officer pack.
   */
  describe('a session opened after the apply', () => {
    const appliedTrustKey = () => join('trust', `lab-a.applied-trust-g${applied.generation}.json`);
    const afterStep = (id: StepId) => afterReport.steps.find((step) => step.id === id);

    it('carries the generation in force and the chain behind it', async () => {
      const document = JSON.parse(await readFile(join(afterDir, appliedTrustKey()), 'utf8')) as {
        generation: number;
        trustHash: string;
      };

      expect(document.generation).toBe(applied.generation);
      expect(document.trustHash).toBe(applied.trustHash);
      const chain = JSON.parse(await readFile(join(afterDir, 'trust', 'lab-a.provenance.json'), 'utf8')) as {
        records: { record: { generation: number } }[];
      };
      expect(chain.records.map((signed) => signed.record.generation)).toEqual([
        ...Array(applied.generation + 1).keys(),
      ]);
    });

    it('is checked against that generation, and the step does not fail', () => {
      const lines = afterStep('evidence')?.findings.map((finding) => finding.line) ?? [];

      expect(lines.some((line) => line.includes(`trust of lab-a at generation ${applied.generation}`))).toBe(true);
      expect(afterStep('evidence')?.status, renderText(afterReport, { verbose: true })).not.toBe('failed');
      expect(afterReport.verdict, renderText(afterReport, { verbose: true })).not.toBe('FAILED');
    });

    it('is incomplete with the generation taken out, not verified against the pack', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-stripped-'));
      await cp(afterDir, dir, { recursive: true });
      /* The shape QA found, reproduced as an edit to a bundle that is otherwise
         exactly what the node wrote: what is gone is the section this session's
         digest decisions were taken under. A reader told nothing would check them
         against the officer pack, which the node stopped using at the apply. */
      await rm(join(dir, appliedTrustKey()));
      /* Out of both places it travels, since SUP-1458: the chain document
         publishes the section of every generation inline, because that is the one
         file that can be complete for a store spanning a re-signed pack. Taking
         only the `gN` file out leaves the section in the bundle. */
      const chainPath = join(dir, 'trust', 'lab-a.provenance.json');
      const chain = JSON.parse(await readFile(chainPath, 'utf8')) as { sections?: { generation: number }[] };
      chain.sections = (chain.sections ?? []).filter((section) => section.generation !== applied.generation);
      await writeFile(chainPath, `${JSON.stringify(chain)}\n`, 'utf8');
      await rehash(dir);

      const stripped = await verifyBundle(dir, { anchor });

      expect(
        stripped.missing.some((line) =>
          line.includes(`lab-a records trust generation ${applied.generation} in trust/lab-a.provenance.json`),
        ),
        renderText(stripped, { verbose: true }),
      ).toBe(true);
      // Incomplete and not wrong: a stripped bundle and a tampered one are
      // different accusations, and nothing here was checked and found false.
      expect(stripped.steps.find((step) => step.id === 'evidence')?.status).toBe('missing');
      expect(stripped.verdict).not.toBe('VERIFIED');
    }, 60_000);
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
