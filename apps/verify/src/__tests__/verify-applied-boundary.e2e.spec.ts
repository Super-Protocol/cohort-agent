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
import type { ConsoleBoundary, ConsoleExport } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * `verify` over a session whose boundary an officer changed half-way through
 * (ADR-010 §2.5 steps 3a and 5a, SUP-1380).
 *
 * The claim ADR-003 made, and that ADR-010 §2.4 is careful not to weaken, is that
 * a policy set signed by the node's own key would be "just configuration the
 * deployer chose". What makes an applied set different is everything this suite
 * checks:
 *
 * - **3a.** `identity.json` lists a signing key, and the *other* node's signed
 *   `handshake.peer.identity` span records having seen that very kid served on
 *   the hostname whose TLS leaf is in the deployment's evidence. The node does
 *   not attest itself.
 * - **5a.** The set verifies with a signing key that document lists, and
 *   `provenance.json` carries an unbroken chain of applied records back to a set
 *   the **published** officer key signed — each record signed, each naming the
 *   role, the opaque subject hash and the issuer that authorized it.
 *
 * And the failure the two exist for: a set signed by the signing key with no chain
 * behind it is FAILED, not "not proven". That is the forged-set case of §2.4, and
 * the second half of this suite produces it by taking the chain out of a bundle
 * that is otherwise entirely genuine.
 */
describe('verify over a boundary an officer applied mid-session', () => {
  const SESSION_ID = 's-cohort-applied';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  let appliedHash: string;
  let generation0Hash: string;
  let rolledBack: { generation: number; policyHash: string };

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

    // One handshake under the boundary the officer signed, so the bundle carries a
    // decision taken under generation 0 as well as one taken under what follows.
    const first = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: CLINIC_PROPOSAL,
    });
    expect(first.outcome).toBe('ADMITTED');
    generation0Hash = first.policyHash as string;

    // The officer raises the floor, through the console, with a real token.
    const page = (await (
      await fetch(`${lab.nodeOrigin}/internal/console/boundary`, {
        headers: { authorization: `Bearer ${await idp.token({ roles: ['officer'] })}` },
      })
    ).json()) as ConsoleBoundary;
    const applied = await fetch(`${lab.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'a.officer' })}`,
      },
      body: JSON.stringify({
        slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '15' } : slot)),
        summaries: summariesOf(page),
        baseGeneration: page.generation ?? 0,
        reason: 'the ethics board raised the floor',
      }),
    });
    expect(applied.status).toBe(200);
    const atFifteen = (await applied.json()) as { generation: number; policyHash: string };
    appliedHash = atFifteen.policyHash;

    // And a handshake under the new one, so both generations are named by the
    // session's own receipts and both have to be replayable from the bundle.
    await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL, minSampleSize: 15 },
    });

    // Then the officer rolls it back, which is a **new** generation whose meaning
    // hash equals generation 0's (ADR-010 §3.6): history is never rewound. The
    // chain therefore carries one hash twice, which is the case step 5a has to read
    // forwards — the change a reader is owed is the one that put the set in force,
    // not the one it was rolled back to.
    const back = await fetch(`${lab.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'a.officer' })}`,
      },
      body: JSON.stringify({
        slots: page.slots,
        summaries: summariesOf(page),
        baseGeneration: atFifteen.generation,
        reason: 'the board changed its mind',
      }),
    });
    expect(back.status).toBe(200);
    rolledBack = (await back.json()) as { generation: number; policyHash: string };
    expect(rolledBack.policyHash).toBe(generation0Hash);

    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-applied-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-applied-'));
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

  it('carries both generations, so every decision of the session can be replayed', () => {
    const lines = linesOf('cedar');

    expect(lines.some((line) => line.includes(generation0Hash))).toBe(true);
    expect(lines.some((line) => line.includes(appliedHash))).toBe(true);
    expect(stepOf('cedar')?.status, renderText(report, { verbose: true })).not.toBe('failed');
  });

  it('step 3a: the signing key is attested by the other node having observed it', () => {
    const attested = linesOf('identity').filter((line) => line.includes('signing key'));

    expect(attested.some((line) => line.includes('attested by observation of clinic'))).toBe(true);
    expect(attested.some((line) => line.includes('not attested by observation'))).toBe(false);
  });

  it('step 5a: the applied set has an unbroken chain back to the set its officer signed', () => {
    const chain = linesOf('cedar').filter((line) => line.startsWith(`boundary ${appliedHash}:`));

    expect(chain).toHaveLength(1);
    expect(chain[0]).toContain('applied through the console by an officer, authorized by');
    expect(chain[0]).toContain('identity attested by the identity provider, not by hardware');
    expect(chain[0]).toContain('signed inside deployment');
    // The wording ADR-010 §2.6 forbids, which this is the one line most tempted by.
    for (const line of chain) {
      expect(line).not.toContain('the officer signed');
      expect(line).not.toContain('hardware-verified');
    }
  });

  it('reads a rolled-back generation forwards: the change that put the set in force', () => {
    // Generation 0 and generation 2 mean the same thing, and only generation 2 was
    // applied through the console. Reading the chain from the front would have
    // named generation 0 — which nobody authorized — for generation 2's change, and
    // said "authorized by undefined" where an issuer should be.
    const lines = linesOf('cedar').filter((line) => line.startsWith(`boundary ${generation0Hash}:`));

    expect(rolledBack.generation).toBe(2);
    expect(lines.some((line) => line.includes('applied through the console by an officer, authorized by'))).toBe(true);
    expect(lines.every((line) => !line.includes('undefined'))).toBe(true);
    // Generation 0's own directory is still the officer's set and still reads as
    // one: it verifies with the officer key and never reaches step 5a.
    expect(linesOf('cedar').some((line) => line.includes(`(${generation0Hash}) signed by`))).toBe(true);
  });

  it('says the identity provider is not attested where the pack pins no evidence for it', () => {
    const notProven = stepOf('cedar')?.findings.filter((finding) => finding.status === 'not-proven') ?? [];

    // This run's pack pins no `trust.identityProvider.evidence`, so which provider
    // authorized the change is recorded and not attested — an absence a reader is
    // told about rather than a default that hides it.
    expect(notProven.some((finding) => finding.line.includes('identity provider'))).toBe(true);
  });

  it('fails a set signed by the signing key with no chain behind it', async () => {
    const forged = await mkdtemp(join(tmpdir(), 'cohort-verify-forged-'));
    await mkdir(forged, { recursive: true });
    await copyTree(bundleDir, forged);
    // Everything about this bundle is genuine: the set was really compiled and
    // really signed by a key `identity.json` really publishes, and a peer really
    // observed that key. What is gone is the chain of applied records — which is
    // exactly the deployer-who-holds-both residual of §6, and the one thing that
    // tells a set this node ran from a set somebody signed with its key.
    await rm(join(forged, 'policies', 'lab-a', 'provenance.json'));
    await rehash(forged);

    const without = await verifyBundle(forged, { anchor });
    const cedar = without.steps.find((step) => step.id === 'cedar');

    expect(cedar?.status).toBe('failed');
    expect(cedar?.findings.some((finding) => finding.line.includes('is not a set this node ever ran'))).toBe(true);
    expect(without.verdict).not.toBe('VERIFIED');
  }, 60_000);

  it('fails a generation the chain does not record, which is a forged set with a chain beside it', async () => {
    const forged = await mkdtemp(join(tmpdir(), 'cohort-verify-gap-'));
    await mkdir(forged, { recursive: true });
    await copyTree(bundleDir, forged);
    const path = join(forged, 'policies', 'lab-a', 'provenance.json');
    const provenance = JSON.parse(await readFile(path, 'utf8')) as {
      records: { record: { generation: number } }[];
    };
    // The chain keeps its origin and loses the record for the newest generation,
    // which is the generation the set in the bundle *is*. Every signature that is
    // left still checks; what is gone is the one thing that says this node ever
    // applied the set it is serving.
    const newest = Math.max(...provenance.records.map((entry) => entry.record.generation));
    provenance.records = provenance.records.filter((entry) => entry.record.generation !== newest);
    await writeFile(path, `${JSON.stringify(provenance)}\n`, 'utf8');
    await rehash(forged);

    const report = await verifyBundle(forged, { anchor });
    const cedar = report.steps.find((step) => step.id === 'cedar');

    expect(cedar?.status, renderText(report, { verbose: true })).toBe('failed');
    expect(
      cedar?.findings.some((finding) => finding.line.includes(`the bundle archives generation ${newest}`)),
      renderText(report, { verbose: true }),
    ).toBe(true);
  }, 60_000);

  it('fails a chain whose origin the published officer key did not sign', async () => {
    const reanchored = await mkdtemp(join(tmpdir(), 'cohort-verify-reanchored-'));
    await mkdir(reanchored, { recursive: true });
    await copyTree(bundleDir, reanchored);
    const path = join(reanchored, 'policies', 'lab-a', 'provenance.json');
    const provenance = JSON.parse(await readFile(path, 'utf8')) as {
      records: { record: { signerKid: string } }[];
    };
    // A chain that starts somewhere else: the records still verify with the keys
    // the document publishes, and the origin is no longer a set the officer the
    // repository publishes ever signed.
    (provenance.records[0] as { record: { signerKid: string } }).record.signerKid = 'another-officer';
    await writeFile(path, `${JSON.stringify(provenance)}\n`, 'utf8');
    await rehash(reanchored);

    const report = await verifyBundle(reanchored, { anchor });
    const cedar = report.steps.find((step) => step.id === 'cedar');

    expect(cedar?.status).toBe('failed');
    expect(
      cedar?.findings.some((finding) => finding.line.includes('publishes officer')),
      renderText(report, { verbose: true }),
    ).toBe(true);
  }, 60_000);
});

/**
 * `verify` over a boundary an officer **imported** rather than applied
 * (ADR-010 §3.7, SUP-1404).
 *
 * A generation whose set was signed inside *another* deployment — the one the
 * archive was exported from — and put in force here by this officer. Both halves
 * of that have to reach the report, because a headline saying "signed inside
 * deployment <this digest>" would be a claim about the wrong enclave: the key
 * that signed the set is one this deployment holds as a **retired** key, which is
 * exactly what the import adopted it as, and which is what step 5a resolves the
 * signer through.
 *
 * The archive is imported back into the deployment it came from, which is a
 * legitimate import and the cheapest way to produce the record: the officer is
 * the same, so the anchor holds; the chain is this node's own; and it still takes
 * a generation of its own with a `set.imported` record, because history is never
 * rewound.
 */
describe('verify over a boundary an officer imported', () => {
  const SESSION_ID = 's-cohort-imported';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let report: VerifyReport;
  let importedHash: string;
  let sourceDigest: string;
  let sourceGeneration: number;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { 'lab-a': idp.pack },
      oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
      stateDirectories: { 'lab-a': await mkdtemp(join(tmpdir(), 'cohort-state-lab-a-imported-')) },
      stateKeys: { 'lab-a': randomBytes(32).toString('base64') },
      sessionId: SESSION_ID,
      signedReceipts: true,
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');

    const officer = async (): Promise<string> =>
      await idp.token({ roles: ['officer'], preferredUsername: 'a.officer' });
    const call = async (path: string, init?: RequestInit): Promise<Response> =>
      await fetch(`${lab.nodeOrigin}${path}`, {
        ...init,
        headers: { ...(init?.headers ?? {}), authorization: `Bearer ${await officer()}` },
      });

    // One applied generation, so the archive carries a set signed by this node's
    // signing key rather than only the officer's own generation 0.
    const page = (await (await call('/internal/console/boundary')).json()) as ConsoleBoundary;
    const applied = await call('/internal/console/boundary/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '15' } : slot)),
        summaries: summariesOf(page),
        baseGeneration: page.generation ?? 0,
        reason: 'the ethics board raised the floor',
      }),
    });
    expect(applied.status).toBe(200);
    importedHash = ((await applied.json()) as { policyHash: string }).policyHash;

    const archive = (await (await call('/internal/console/export')).json()) as ConsoleExport;
    sourceDigest = archive.source.evidenceDigest;
    sourceGeneration = archive.source.generation;
    const imported = await call('/internal/console/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(archive),
    });
    expect(imported.status).toBe(200);

    // A handshake under the imported generation, so the session's own receipts
    // name the set this report is about.
    const decision = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL, minSampleSize: 15 },
    });
    expect(decision.outcome).toBe('ADMITTED');
    for (const peer of [clinic, lab]) await peer.receipts.flush();

    const bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-imported-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-imported-'));
    for (const peer of [clinic, lab]) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }
    report = await verifyBundle(bundleDir, { anchor: await loadTrustAnchor(anchorDir) });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  it('says the boundary was restored from an export, and names the deployment it was signed in', () => {
    const lines = report.steps.find((step) => step.id === 'cedar')?.findings.map((finding) => finding.line) ?? [];
    const headline = lines.find((line) => line.startsWith(`boundary ${importedHash}:`) && line.includes('restored'));

    expect(headline, renderText(report, { verbose: true })).toBeDefined();
    expect(headline).toContain(`generation ${sourceGeneration}`);
    expect(headline).toContain(sourceDigest.slice(0, 12));
    // And it does **not** claim the set was signed inside the deployment serving
    // this bundle, which is the sentence an applied generation gets.
    expect(headline).not.toContain('signed inside deployment');
  });

  it('still passes step 5a: an imported generation has an unbroken chain to its officer', () => {
    const cedar = report.steps.find((step) => step.id === 'cedar');

    expect(cedar?.status, renderText(report, { verbose: true })).not.toBe('failed');
  });
});

/** The `@summary` of each policy, as the officer wrote it in the set in force. */
function summariesOf(page: ConsoleBoundary): Record<string, string> {
  return Object.fromEntries(
    page.source
      .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
      .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
  );
}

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

async function copyTree(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true });
}
