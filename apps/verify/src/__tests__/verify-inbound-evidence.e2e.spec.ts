import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CLINIC_PROPOSAL, Cohort, type Peer } from '@cohort-agent/node/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, loadTrustAnchor } from '../verify/anchor.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * `verify --from` over an arc that stopped before the responder answered
 * (SUP-1453 acceptance).
 *
 * The reader's end of the defect. On the `0.2.4` recording stand Pharma asked the
 * Clinic, the Clinic admitted it, and the Clinic then could not gather from a
 * laboratory that had revoked it a moment earlier — so it never answered Pharma
 * and never verified Pharma on the way out. A node archived a peer's Deployment
 * Evidence only where it verified it **outbound**, so the Clinic's part of that
 * session carried the identity it had observed of Pharma and none of the evidence
 * behind it, and a reader with the hostnames was handed:
 *
 *     INCOMPLETE — 1 required part missing
 *     × pharma: evidence/pharma.bundle.json is not in the bundle, so its
 *       Deployment Evidence cannot be re-checked
 *
 * Which says nothing about what actually went wrong, and withholds exactly the
 * participant a reader would want to check: the sponsor whose question was
 * admitted and never answered.
 *
 * So the arc here is cut short on purpose — one admitted handshake, no answer, no
 * laboratory, no message — and it is assembled and verified the real way: each
 * node serves its own part through its own gate, every file is checked against the
 * hash in the manifest it travelled with, and the verdict is the one a sceptic
 * with two hostnames reaches.
 */
describe('verify --from over an arc cut short before the responder answered', () => {
  const ORGANIZATIONS = ['pharma', 'clinic'] as const;
  /** An id of the shape a sponsor's node mints. */
  const SESSION = 's-01MB8A2H4RJ65KC2T3CKZ9Z01M';

  let cohort: Cohort;
  let peers: Peer[];
  let report: VerifyReport;

  const stepOf = (id: StepId) => report.steps.find((step) => step.id === id);
  const linesOf = (id: StepId) => stepOf(id)?.findings.map((finding) => finding.line) ?? [];

  beforeAll(async () => {
    cohort = await Cohort.start([...ORGANIZATIONS], {
      // The production receipt transport: the parts below are the signed spans a
      // gate actually publishes, which is what the merge checks each file against.
      signedReceipts: true,
    });
    peers = ORGANIZATIONS.map((organization) => cohort.peer(organization));

    // The whole arc: Pharma asks, the Clinic admits — and nothing else happens.
    // The driver is off, so the Clinic answers nothing and never calls Pharma
    // back, which is the condition the defect needed.
    const decision = await cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
      requesterSessionId: SESSION,
    });
    expect(decision.outcome).toBe('ADMITTED');
    for (const peer of peers) await peer.receipts.flush();

    const out = await mkdtemp(join(tmpdir(), 'cohort-cut-short-bundle-'));
    const assembled = await assembleBundle({
      hosts: peers.map((peer) => peer.hostname),
      sessionId: SESSION,
      out,
      fetcher: gateFetcher(peers),
    });
    expect(assembled.problems).toEqual([]);
    expect(assembled.parts).toHaveLength(ORGANIZATIONS.length);

    // The anchor an operator runs with: each organization's officer-signed trust
    // section, with no key material in it.
    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-cut-short-anchor-'));
    for (const peer of peers) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }

    report = await verifyBundle(out, { anchor: await loadTrustAnchor(anchorDir) });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  /** The line the defect produced, and the one it withheld. */
  it('re-checks the sponsor’s Deployment Evidence, which only ever called in', () => {
    const lines = linesOf('evidence');
    const transcript = renderText(report, { verbose: true });

    expect(lines.join('\n'), transcript).not.toContain('pharma: evidence/pharma.bundle.json is not in the bundle');
    // And re-checked for real, against the pinned root and the digest the Clinic's
    // officer approved — which is the line the reader was owed and did not get.
    expect(
      lines.filter((line) => /^pharma \(pharma\..+\): evidence [0-9a-f]{64} approved by clinic/.test(line)),
      transcript,
    ).toHaveLength(1);
  });

  /**
   * The same absence reached step 3 and step 4 from their own ends: a node with no
   * archived evidence has a digest and a leaf nothing re-checks, and span
   * signatures bound to a digest no deployment vouches for.
   */
  it('binds the sponsor’s receipt key to a deployment, not to a digest nothing vouches for', () => {
    const unproven = report.notProven.join('\n');
    const transcript = renderText(report, { verbose: true });

    expect(unproven, transcript).not.toContain('pharma: no archived Deployment Evidence of it travels in this bundle');
    expect(linesOf('signatures').join('\n'), transcript).not.toContain('not re-checked: no archived evidence');
  });

  /**
   * And the verdict word the defect moved. `missing` is "a part the bundle has to
   * carry and does not", and an arc that stopped part-way used to publish one per
   * peer it had admitted and not called back — a verdict about the bundle's
   * contents standing in for a verdict about the session.
   */
  it('reads no part as missing, so an unanswered question is not INCOMPLETE', () => {
    const missing = report.steps.filter((step) => step.status === 'missing');

    expect(
      missing.map((step) => step.id),
      renderText(report, { verbose: true }),
    ).toEqual([]);
    expect(report.verdict).not.toBe('INCOMPLETE');
  });
});

/**
 * `verify --from` over an arc whose middle organization was re-signed mid-session
 * (SUP-1453, the shape the fix had to avoid).
 *
 * Archiving a caller's evidence under `evidence/<org>.bundle.json` — the name the
 * node that *initiates* to an organization writes — would have fixed the arc above
 * and broken the storyboard's own. Pharma asks the Clinic, so Pharma's part
 * carries the Clinic's evidence as Pharma pinned it; the Clinic then asks a
 * laboratory, so the laboratory's part carries the Clinic's evidence as *its* gate
 * pinned it. The platform re-signs a deployment's evidence every 60 s, so those
 * are two sets of bytes for one claim — and under one name `assembleBundle`
 * reports `evidence/clinic.bundle.json is published by more than one host with
 * different bytes` and step 1 fails a session in which nothing went wrong.
 *
 * The re-signing is not simulated: `republishForCurrentLeaf` is what the
 * platform's producer does within 60 seconds of any renewal, same digest, same
 * leaf, new `issuedAt` and a new signature over it.
 */
describe('verify --from over an arc whose middle organization was re-signed mid-session', () => {
  const ORGANIZATIONS = ['pharma', 'clinic', 'lab-a'] as const;
  const SESSION = 's-01MB89J3GFZ69M6EKWBYXVGW9Q';

  let cohort: Cohort;
  let peers: Peer[];
  let assembled: Awaited<ReturnType<typeof assembleBundle>>;
  let report: VerifyReport;

  beforeAll(async () => {
    cohort = await Cohort.start([...ORGANIZATIONS], { signedReceipts: true });
    peers = ORGANIZATIONS.map((organization) => cohort.peer(organization));

    // Pharma asks the Clinic: Pharma's node pins the Clinic outbound, the Clinic's
    // gate pins Pharma inbound.
    const originating = await cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
      requesterSessionId: SESSION,
    });
    expect(originating.outcome).toBe('ADMITTED');

    // The producer re-signs the Clinic's evidence, as it does every 60 s.
    await cohort.peer('clinic').fake.republishForCurrentLeaf();

    // The Clinic brings in a laboratory under the passport Pharma issued: Lab A's
    // gate now pins the Clinic inbound, and what it fetches is the new bytes.
    const delegated = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL, attributeClasses: ['biomarker.x.presence'] },
      taskId: originating.passport?.taskId ?? '',
      requesterSessionId: SESSION,
    });
    expect(delegated.outcome).toBe('ADMITTED');
    for (const peer of peers) await peer.receipts.flush();

    const out = await mkdtemp(join(tmpdir(), 'cohort-resigned-bundle-'));
    assembled = await assembleBundle({
      hosts: peers.map((peer) => peer.hostname),
      sessionId: SESSION,
      out,
      fetcher: gateFetcher(peers),
    });

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-resigned-anchor-'));
    for (const peer of peers) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }

    report = await verifyBundle(out, { anchor: await loadTrustAnchor(anchorDir) });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  it('merges the three parts, with no two of them contesting one name', () => {
    expect(assembled.problems.join('\n')).toEqual('');
    expect(assembled.parts).toHaveLength(ORGANIZATIONS.length);
  });

  it('re-checks every participant, the twice-pinned organization included', () => {
    const missing = report.steps.filter((step) => step.status === 'missing');

    expect(
      missing.map((step) => step.id),
      renderText(report, { verbose: true }),
    ).toEqual([]);
    expect(report.verdict).not.toBe('INCOMPLETE');
    // One line per organization that approved the Clinic's digest, so the copy the
    // merge kept was re-checked against every other participant's trust section.
    expect(
      report.steps
        .find((step) => step.id === 'evidence')
        ?.findings.filter((finding) => /^clinic \(clinic\..+\): evidence [0-9a-f]{64} approved by/.test(finding.line)),
      renderText(report, { verbose: true }),
    ).toHaveLength(ORGANIZATIONS.length - 1);
  });
});

/** The one thing a local run cannot do: reach a public hostname. */
function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}
