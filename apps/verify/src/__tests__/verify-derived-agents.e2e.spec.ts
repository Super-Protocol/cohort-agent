import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AGENT_TYPE, agentSpiffeId, entityKey } from '@cohort-agent/boundary';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '@cohort-agent/node/testing';
import { hexDigest } from '@cohort-agent/peer-attestation';
import type { HandshakeDecision } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { BUNDLE } from '../verify/bundle.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * The entity set of a decision, rebuilt from the two documents somebody signed
 * (SUP-1428, ADR-003 item 2 as amended).
 *
 * Since the `Cohort::Agent` entities are derived from the approved digests rather
 * than restated in `entities.json`, the snapshot in the bundle is the only place
 * they are written down — and a snapshot is a file the node wrote about its own
 * decision. What makes it evidence is that it is reproducible: the signed entity
 * store inside the archived policy set, under the officer's file manifest, plus
 * the trust section, under the officer's signature. `verify` rebuilds the set from
 * those two and refuses a snapshot that is not it.
 *
 * The forgery this closes is the one that matters. A snapshot naming an agent no
 * published section approves is how a replay could be made to agree with the
 * admission of a version nobody approved — the very claim the storyboard's BLOCKED
 * scene rests on. The hash on the receipt already pins the snapshot to the
 * decision; this pins the snapshot to the officer.
 *
 * The session is the real one: two real pairs of containers, a real handshake, a
 * real bundle assembled over the gates. Only the tampering is arranged, and it is
 * arranged by editing a file of a copy of the bundle — which is exactly what the
 * attack is.
 */
describe('the entity set of a decision, rebuilt from the published documents', () => {
  const SESSION_ID = 's-cohort-derived-agents';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let decision: HandshakeDecision;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  /** The snapshot the Laboratory's own evaluation was taken against. */
  let snapshotFile: string;

  const stepOf = (of: VerifyReport, id: StepId) => of.steps.find((step) => step.id === id);
  const linesOf = (of: VerifyReport) => (stepOf(of, 'cedar')?.findings ?? []).map((finding) => finding.line);

  /** `verify` over a copy of the bundle with one snapshot replaced. */
  async function verifyWith(entities: readonly unknown[]): Promise<VerifyReport> {
    const tampered = await mkdtemp(join(tmpdir(), 'cohort-verify-derived-tampered-'));
    await cp(bundleDir, tampered, { recursive: true });
    await writeFile(join(tampered, snapshotFile), `${JSON.stringify(entities, null, 2)}\n`, 'utf8');
    return await verifyBundle(tampered, { anchor });
  }

  beforeAll(async () => {
    cohort = await Cohort.start(['clinic', 'lab-a'], { sessionId: SESSION_ID, signedReceipts: true });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');

    decision = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: CLINIC_PROPOSAL,
    });
    expect(decision.outcome, decision.reason).toBe('ADMITTED');
    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-derived-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);
    snapshotFile = BUNDLE.entities(lab.organization, hexDigest(decision.exchangeHash));

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-derived-'));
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
  });

  it('is a bundle whose signed stores name no agent and whose snapshots do', async () => {
    const signed = JSON.parse(
      await readFile(join(bundleDir, BUNDLE.policySet(lab.organization), 'entities.json'), 'utf8'),
    ) as Record<string, unknown>[];
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as Record<string, unknown>[];

    const agentsOf = (entities: readonly Record<string, unknown>[]) =>
      entities.map((entity) => entityKey(entity as never)).filter((key) => key.startsWith(`${AGENT_TYPE}::`));
    expect(agentsOf(signed)).toEqual([]);
    // The Laboratory's own agent and the Clinic's, derived from the trust section
    // it was running: the node is the principal of what it requests and the Clinic
    // is the principal of this exchange.
    expect(agentsOf(snapshot).length).toBeGreaterThan(0);
  });

  /**
   * Where the own agent comes from. A node is the principal of every exchange it
   * requests and is held to the version it **runs**, which is
   * `trust.boundary.evidenceDigest` and not its entry in `approvedDigests` — the
   * two may deliberately differ, and on Laboratory C of the storyboard they do.
   * `verify` rebuilds from the same two fields, so a rebuild that read the
   * approvals alone would read such a bundle as a forged one; the divergence
   * itself is pinned on the committed packs by `packages/boundary`'s own case.
   */
  it('names each node under the version its pack says it runs', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as Record<string, unknown>[];
    const boundary = (lab.packDocument as { trust: { boundary: { evidenceDigest: string } } }).trust.boundary;

    expect(snapshot.map((entity) => entityKey(entity as never))).toContain(
      `${AGENT_TYPE}::"${agentSpiffeId({
        trustDomain: lab.hostname,
        component: 'node',
        evidenceDigest: boundary.evidenceDigest,
      })}"`,
    );
  });

  it('replays every decision of an untouched bundle', () => {
    expect(stepOf(report, 'cedar')?.status, renderText(report, { verbose: true })).not.toBe('failed');
    expect(linesOf(report), renderText(report, { verbose: true })).toContain(
      'Cedar decisions replayed: 2 of 2 reproduced from the archived requests and entity sets',
    );
  });

  it('refuses a snapshot that names an agent the published trust approves no version for', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as Record<string, unknown>[];
    const forged = agentSpiffeId({
      trustDomain: clinic.hostname,
      component: 'node',
      evidenceDigest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47',
    });
    const tampered = await verifyWith([
      ...snapshot,
      {
        uid: { type: AGENT_TYPE, id: forged },
        attrs: { role: 'clinic', deploymentDigest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47' },
        parents: [{ type: 'Cohort::Organization', id: 'clinic' }],
      },
    ]);

    expect(stepOf(tampered, 'cedar')?.status).toBe('failed');
    expect(
      linesOf(tampered).some((line) => line.includes(forged) && line.includes('accounts for')),
      renderText(tampered, { verbose: true }),
    ).toBe(true);
  });

  /**
   * The other half of the same rebuild. A digest is inside an agent's id, so
   * re-labelling one cannot admit a version nobody approved — but the role is what
   * the Session Room names a party by, and a snapshot is not where a reader should
   * have to take it on trust.
   */
  it('refuses a derived agent whose role is not the one the published trust gives it', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as {
      uid: { type: string; id: string };
      attrs: Record<string, unknown>;
    }[];
    const tampered = await verifyWith(
      snapshot.map((entity) =>
        entity.uid.type === AGENT_TYPE && entity.uid.id.includes(clinic.hostname)
          ? { ...entity, attrs: { ...entity.attrs, role: 'sponsor' } }
          : entity,
      ),
    );

    expect(stepOf(tampered, 'cedar')?.status).toBe('failed');
    expect(
      linesOf(tampered).some((line) => line.includes('the published documents of')),
      renderText(tampered, { verbose: true }),
    ).toBe(true);
  });

  /**
   * The case that is neither an addition nor a removal: an entity whose id is the
   * signed store's and whose attributes are not. A dataset with a wider
   * `attributeClasses` is the one that matters — the permits read
   * `resource.attributeClasses.containsAll(context.attributeClasses)`, so widening
   * it in a snapshot is how a replay could be made to agree with the release of a
   * class the officer never declared. Accepted by key alone it passed; the
   * comparison is by canonical form.
   */
  it('refuses a snapshot whose dataset carries attribute classes the officer did not sign', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as {
      uid: { type: string; id: string };
      attrs: Record<string, unknown>;
    }[];
    const tampered = await verifyWith(
      snapshot.map((entity) =>
        entity.uid.type === 'Cohort::Dataset'
          ? { ...entity, attrs: { ...entity.attrs, attributeClasses: ['age.band', 'dx.c50', 'genome.sequence'] } }
          : entity,
      ),
    );

    expect(stepOf(tampered, 'cedar')?.status).toBe('failed');
    expect(
      linesOf(tampered).some((line) => line.includes('genome.sequence') && line.includes('the published documents of')),
      renderText(tampered, { verbose: true }),
    ).toBe(true);
  });

  /** And the same about an organization, whose trust domain is what an agent is derived for. */
  it('refuses a snapshot whose organization is re-pointed at another trust domain', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as {
      uid: { type: string; id: string };
      attrs: Record<string, unknown>;
    }[];
    const tampered = await verifyWith(
      snapshot.map((entity) =>
        entity.uid.type === 'Cohort::Organization' && entity.uid.id === 'lab-b'
          ? { ...entity, attrs: { ...entity.attrs, trustDomain: 'lab-b.attacker.example' } }
          : entity,
      ),
    );

    expect(stepOf(tampered, 'cedar')?.status).toBe('failed');
    expect(
      linesOf(tampered).some((line) => line.includes('lab-b.attacker.example')),
      renderText(tampered, { verbose: true }),
    ).toBe(true);
  });

  it('refuses a snapshot an entity the signed store names was taken out of', async () => {
    const snapshot = JSON.parse(await readFile(join(bundleDir, snapshotFile), 'utf8')) as {
      uid: { type: string; id: string };
    }[];
    const tampered = await verifyWith(snapshot.filter((entity) => entity.uid.type !== 'Cohort::AttributeClass'));

    expect(stepOf(tampered, 'cedar')?.status).toBe('failed');
    expect(
      linesOf(tampered).some((line) => line.includes('and the archived set does not')),
      renderText(tampered, { verbose: true }),
    ).toBe(true);
  });
});

/** Every fetch the assembler makes, answered by the gate of the host it names. */
function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}
