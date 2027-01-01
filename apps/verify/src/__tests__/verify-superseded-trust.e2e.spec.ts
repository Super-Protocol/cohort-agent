import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CLINIC_PROPOSAL,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  startIdentityProvider,
} from '@cohort-agent/node/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * `verify` over the one store a re-signed pack is guaranteed to catch: the
 * opening act (SUP-1458).
 *
 * Every node re-opens `s-cohort` at start-up, so its store is on the claim across
 * every lifetime the deployment has. A rollout re-signs each organization's pack
 * twice and the second pass goes through `unpublish → reconfigure → publish`,
 * which keeps the claim — so the node finds a chain whose generation 0 was built
 * from the **previous** pack, archives it and re-anchors (ADR-010 §3.4).
 *
 * What that leaves in the store is two halves that disagree, both correct about
 * their own moment: an officer-signed section from the first lifetime, because the
 * bundle is append-only and the first write wins, and a chain from the second.
 * Through `0.2.5` the node published the chain in force alone, so the store's own
 * archived section could not be loaded at all — ten failures over five nodes and
 * not a single signature reached, which is how it was found.
 *
 * Two lifetimes over one claim and one set of receipt stores, with a handshake in
 * each, and `verify` over the one bundle they wrote. The roots are what re-signs
 * the pack: each `Cohort.start` stands up its own `FakePeer`, so the trust section
 * of the second run pins different certificates and hashes differently — the same
 * re-anchoring the rollout's second pass produces, for the same reason.
 */
describe('verify over a session whose store outlived a re-signing of the pack', () => {
  /** The opening act, re-opened at every start: the store the defect was found on. */
  const SESSION_ID = 's-cohort';

  let cohort: Cohort | undefined;
  let idp: FakeIdentityProvider;
  let clinic: Peer;
  let lab: Peer;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  let firstAnchorHash: string;

  const stepOf = (id: StepId) => report.steps.find((step) => step.id === id);
  const linesOf = (id: StepId) => stepOf(id)?.findings.map((finding) => finding.line) ?? [];

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    const receiptsDirectories = {
      clinic: await mkdtemp(join(tmpdir(), 'cohort-receipts-clinic-')),
      'lab-a': await mkdtemp(join(tmpdir(), 'cohort-receipts-lab-a-')),
    };
    const stateDirectories = {
      clinic: await mkdtemp(join(tmpdir(), 'cohort-state-clinic-')),
      'lab-a': await mkdtemp(join(tmpdir(), 'cohort-state-lab-a-')),
    };
    const stateKeys = {
      clinic: randomBytes(32).toString('base64'),
      'lab-a': randomBytes(32).toString('base64'),
    };

    const start = async (): Promise<Cohort> => {
      /* Both nodes keep a claim, which is what the recording stand is: every
         organization of the arc runs the console, so every one of them re-opens
         its stores and retires the per-process keys of the lifetime before
         (SUP-1430). A node with no claim publishes no key history and no chain at
         all, and its own first-lifetime spans are then unverifiable for a reason
         that has nothing to do with trust. */
      const run = await Cohort.start(['clinic', 'lab-a'], {
        identityProviders: { clinic: idp.pack, 'lab-a': idp.pack },
        oidcClientSecrets: { clinic: 'the-dashboards-secret', 'lab-a': 'the-dashboards-secret' },
        receiptsDirectories,
        stateDirectories,
        stateKeys,
        sessionId: SESSION_ID,
        signedReceipts: true,
      });
      clinic = run.peer('clinic');
      lab = run.peer('lab-a');
      return run;
    };

    const first = await start();
    /* The packs of the first lifetime, kept so the anchor can publish the roots of
       **both**. Each `Cohort.start` stands up its own `FakePeer`, so the second
       run's trust section pins different certificates — which is what re-signs the
       pack here. On the stand it is the approved digests that move and the cloud
       PKI that does not, so publishing both generations of a root is what a
       repository would already be doing: a pack may pin several roots for one
       cloud, and has to during a rotation (ADR-001 item 4). */
    const firstPacks: Record<string, unknown> = {
      clinic: first.peer('clinic').packDocument,
      'lab-a': first.peer('lab-a').packDocument,
    };
    // The first lifetime's exchange, admitted under the first pack's trust section.
    const before = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: CLINIC_PROPOSAL,
    });
    expect(before.outcome).toBe('ADMITTED');
    firstAnchorHash = await trustHashOfChain(lab, 0);
    for (const peer of [clinic, lab]) await peer.receipts.flush();
    await first.stop();

    // The rollout's second pass: the same claim, the same stores, a pack whose
    // trust section hashes differently.
    cohort = await start();
    const after = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      // A second exchange rather than the first one answered again: a hello nothing
      // new is asked in never goes out.
      proposal: { ...CLINIC_PROPOSAL, minSampleSize: 12 },
    });
    expect(after.outcome).toBe('ADMITTED');
    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-superseded-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-superseded-'));
    for (const peer of [clinic, lab]) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(withRootsOf(anchorPackFrom(peer.packDocument), firstPacks[peer.organization]), null, 2)}\n`,
        'utf8',
      );
    }
    anchor = await loadTrustAnchor(anchorDir);
    report = await verifyBundle(bundleDir, { anchor });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it('carries the chain the re-signed pack superseded, beside the one in force', async () => {
    const chain = JSON.parse(await readFile(join(bundleDir, 'trust', 'lab-a.provenance.json'), 'utf8')) as {
      records: { record: { generation: number; reason?: string } }[];
      sections: { generation: number; trustHash: string }[];
      superseded: { supersededAt: string; records: { record: { generation: number } }[]; sections: unknown[] }[];
    };

    // The chain in force is the second pack's, re-anchored at generation 0.
    expect(chain.records[0]?.record.reason).toBe('pack.superseded');
    expect(chain.sections.map((section) => section.generation)).toEqual(
      chain.records.map((signed) => signed.record.generation),
    );
    // And the chain it replaced, whole.
    expect(chain.superseded).toHaveLength(1);
    expect(chain.superseded[0]?.sections).toHaveLength(chain.superseded[0]?.records.length ?? 0);
    expect(Date.parse(chain.superseded[0]?.supersededAt ?? '')).not.toBeNaN();
  });

  it('keeps the officer-signed section of the lifetime the store was opened in', async () => {
    const pack = JSON.parse(await readFile(join(bundleDir, 'trust', 'lab-a.approved-digests.json'), 'utf8')) as {
      trustSignature?: string;
    };

    // The premise, asserted rather than assumed: the bundle's own officer section
    // is the **first** pack's, and the chain in force is not anchored at it. That
    // is the shape the verdict used to read as a forgery.
    expect(pack.trustSignature).toBeDefined();
    const chain = JSON.parse(await readFile(join(bundleDir, 'trust', 'lab-a.provenance.json'), 'utf8')) as {
      sections: { generation: number; trustHash: string }[];
    };
    expect(chain.sections.find((section) => section.generation === 0)?.trustHash).not.toBe(firstAnchorHash);
  });

  it('is VERIFIED, and says the pack was re-signed during the session', () => {
    const transcript = renderText(report, { verbose: true });

    expect(report.failures, transcript).toEqual([]);
    expect(stepOf('evidence')?.status, transcript).not.toBe('failed');
    expect(
      linesOf('evidence').some((line) => line.includes('re-signed its pack during this session')),
      transcript,
    ).toBe(true);
    expect(report.verdict, transcript).toBe('VERIFIED');
  });
});

/** One anchor pack, publishing the roots of an earlier pack beside its own. */
function withRootsOf(pack: unknown, earlier: unknown): unknown {
  const trust = (pack as { trust: { roots: { fingerprint: string }[] } }).trust;
  const before = (earlier as { trust?: { roots?: { fingerprint: string }[] } } | undefined)?.trust?.roots ?? [];
  const known = new Set(trust.roots.map((root) => root.fingerprint));
  return {
    ...(pack as object),
    trust: { ...trust, roots: [...trust.roots, ...before.filter((root) => !known.has(root.fingerprint))] },
  };
}

/** The hash of one generation of a node's published trust chain, off its ledger. */
async function trustHashOfChain(peer: Peer, generation: number): Promise<string> {
  const response = await fetch(`${peer.gateOrigin}/.well-known/cohort-agent/ledger/trust-provenance.json`);
  if (!response.ok) throw new Error(`${peer.organization} publishes no trust chain: ${response.status}`);
  const document = (await response.json()) as { records: { record: { generation: number; trustHash: string } }[] };
  const record = document.records.find((signed) => signed.record.generation === generation);
  if (record === undefined) throw new Error(`${peer.organization} has no trust generation ${generation}`);
  return record.record.trustHash;
}

function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}
