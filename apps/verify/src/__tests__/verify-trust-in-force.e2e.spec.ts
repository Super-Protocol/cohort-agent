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
import type { VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * The verdict over a session whose peer the **applied** generation approved and
 * the officer pack does not (ADR-010 §4.4, SUP-1452).
 *
 * `verify-applied-trust.e2e.spec.ts` is about an applied section being *read*;
 * this one is about what happens when it is not there, in the one case where the
 * two sections disagree. Laboratory C is the storyboard's patched deployment: its
 * evidence is valid, fresh and hardware-bound, it attests to a digest the
 * Clinic's officer never approved in the pack, and the Clinic BLOCKS it at
 * `attestation.digest` until an officer approves that very version from the
 * console. So a session opened after that apply carries an ADMITTED exchange
 * whose digest decision **only** generation 1 accounts for.
 *
 * Two verdicts, and the difference between them is the whole issue:
 *
 * - With the applied generation in the bundle the exchange is checked against it
 *   and nothing in step 2 fails.
 * - With that one file taken out, the bundle is **INCOMPLETE**. What it must not
 *   be is FAILED: the list left in the bundle is the officer's, the node never
 *   used it, and reporting `evidence … is not a digest the Clinic approves` would
 *   accuse a correct node of tampering. A stripped bundle and a forged one are
 *   different accusations (`report.ts`), and only the second is this node's
 *   fault.
 */
describe('verify over a session whose peer only the applied generation approves', () => {
  const SESSION_ID = 's-cohort-trust-in-force';
  /** Opened by the hello that carries it, after the apply. `s-<ULID>`, as a node mints one. */
  const AFTER_SESSION_ID = 's-01JQ0000000000000000000001';

  let cohort: Cohort;
  let clinic: Peer;
  let labC: Peer;
  let idp: FakeIdentityProvider;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;
  let applied: PeersApplied;
  /** What Laboratory C attests to: the patched version the Clinic's pack approves nowhere. */
  let patched: string;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    cohort = await Cohort.start(['clinic', 'lab-c'], {
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: await mkdtemp(join(tmpdir(), 'cohort-state-clinic-')) },
      stateKeys: { clinic: randomBytes(32).toString('base64') },
      sessionId: SESSION_ID,
      signedReceipts: true,
    });
    clinic = cohort.peer('clinic');
    labC = cohort.peer('lab-c');
    patched = labC.fake.evidenceDigestHex;

    // Refused first, which is what makes the approval below the only thing that
    // admits this peer: the pack names Laboratory C and approves no version of it.
    const refused = await clinic.handshake.initiate({
      peerOrganization: 'lab-c',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(refused.outcome).toBe('BLOCKED');
    expect(refused.stage).toBe('attestation.digest');

    const response = await fetch(`${clinic.nodeOrigin}/internal/console/peers/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'c.officer' })}`,
      },
      body: JSON.stringify({
        baseGeneration: 0,
        approve: {
          hostname: labC.hostname,
          cloudBuild: 'api-6d36444',
          listingVersion: 'v0.2.0',
          digest: patched,
        },
        reason: 'the patched build was inspected and approved',
      }),
    });
    expect(response.status).toBe(200);
    applied = (await response.json()) as PeersApplied;

    // And the handshake again, under a session opened after the apply: admitted
    // this time, by a generation the officer pack does not carry.
    const admitted = await clinic.handshake.initiate({
      peerOrganization: 'lab-c',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
      requesterSessionId: AFTER_SESSION_ID,
    });
    expect(admitted.outcome).toBe('ADMITTED');

    for (const peer of [clinic, labC]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-in-force-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, labC.hostname],
      sessionId: AFTER_SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, labC]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-in-force-'));
    for (const peer of [clinic, labC]) {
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

  it('is an exchange only the applied generation accounts for', async () => {
    const document = JSON.parse(
      await readFile(join(bundleDir, 'trust', `clinic.applied-trust-g${applied.generation}.json`), 'utf8'),
    ) as { trust: { approvedDigests: { digest: string }[] } };

    // The premise, asserted rather than assumed: the version Laboratory C attests
    // to is in the applied section and in no officer-signed one.
    expect(document.trust.approvedDigests.map((entry) => entry.digest)).toContain(patched);
    const pack = JSON.parse(await readFile(join(bundleDir, 'trust', 'clinic.approved-digests.json'), 'utf8')) as {
      trust: { approvedDigests: { digest: string }[] };
    };
    expect(pack.trust.approvedDigests.map((entry) => entry.digest)).not.toContain(patched);
  });

  it('checks the digest decision against that generation, and nothing in step 2 fails', () => {
    const evidence = report.steps.find((step) => step.id === 'evidence');

    expect(
      evidence?.findings.some((finding) =>
        finding.line.includes(`trust of clinic at generation ${applied.generation}`),
      ),
      renderText(report, { verbose: true }),
    ).toBe(true);
    expect(evidence?.status, renderText(report, { verbose: true })).not.toBe('failed');
    expect(report.failures, renderText(report, { verbose: true })).toEqual([]);
  });

  it('is INCOMPLETE and not FAILED with the applied generation taken out', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-in-force-stripped-'));
    await cp(bundleDir, dir, { recursive: true });
    await rm(join(dir, 'trust', `clinic.applied-trust-g${applied.generation}.json`));
    /* Out of both places it travels, since SUP-1458: the chain document publishes
       the section of every generation inline, which is the one file that can be
       complete for a store spanning a re-signed pack. Taking only the `gN` file
       out leaves the section in the bundle, and a bundle that has it is not a
       bundle it was left out of. */
    const chainPath = join(dir, 'trust', 'clinic.provenance.json');
    const chain = JSON.parse(await readFile(chainPath, 'utf8')) as { sections?: { generation: number }[] };
    chain.sections = (chain.sections ?? []).filter((section) => section.generation !== applied.generation);
    await writeFile(chainPath, `${JSON.stringify(chain)}\n`, 'utf8');
    await rehash(dir);

    const stripped = await verifyBundle(dir, { anchor });

    expect(
      stripped.missing.some((line) =>
        line.includes(`clinic records trust generation ${applied.generation} in trust/clinic.provenance.json`),
      ),
      renderText(stripped, { verbose: true }),
    ).toBe(true);
    /* The accusation that must not be made. The officer-signed list is the only
       one left in the bundle, the node never decided by it, and a `fail` naming
       Laboratory C's digest would read as a tampered bundle — `failed` also beats
       `missing` in the verdict, so the one true sentence would be buried under an
       untrue one. */
    expect(stripped.failures, renderText(stripped, { verbose: true })).toEqual([]);
    expect(stripped.steps.find((step) => step.id === 'evidence')?.status).toBe('missing');
    expect(stripped.verdict, renderText(stripped, { verbose: true })).toBe('INCOMPLETE');

    await rm(dir, { recursive: true, force: true });
  }, 60_000);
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
