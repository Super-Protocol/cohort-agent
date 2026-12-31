import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildStore } from '@cohort-agent/boundary';
import {
  CLINIC_PROPOSAL,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  startIdentityProvider,
} from '@cohort-agent/node/testing';
import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { BoundaryApplied, ConsoleBoundary, HandshakeDecision } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { anchorPackFrom, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { BUNDLE } from '../verify/bundle.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * An apply that lands in the window ADR-010 §2.2 opens, between a decision and
 * the entity set archived so that decision can be replayed (SUP-1408).
 *
 * The companion of SUP-1402, which fixed the passport half of the same window.
 * This is the half that needs an apply the *entity set* moves to be worth
 * asserting, and the `classes` slot is the only part of the sentence that lives
 * in `entities.json` rather than in the policies — so this change moves the
 * entity store and leaves the meaning hash exactly where it was. Everything
 * SUP-1380 and SUP-1402 made name the evaluation's boundary therefore agrees
 * either way, and the only thing that can be wrong is the file.
 *
 * Both halves of one handshake open the window, each on its own node:
 *
 * - The **requester** evaluates and then archives, so the apply is awaited inside
 *   the engine call, exactly as `passport-evaluated-boundary.e2e` arranges it.
 * - The **responder** archives before it decides anything (a refusal a reader
 *   cannot replay is a refusal they have to take on trust), and the passport
 *   check is what runs between the two — so that is where its officer's apply
 *   lands.
 *
 * What holds the code is `verify` itself. Its Cedar step rebuilds the store from
 * `entities/<org>/<exchange>.json` and compares the hash to the one the
 * evaluation's receipt names; archiving the engine in force at archive time
 * instead of the one that decided makes an honest session — two organizations
 * that did nothing but change their own boundary while a handshake was in flight
 * — fail that step. A false negative against somebody who did nothing wrong is
 * the one failure a verifier must not produce.
 *
 * The only thing arranged here is each apply's *timing*. The two identity
 * providers, the officer tokens, the compiler, the signing keys, the sealed
 * state and the engine swaps are the real path.
 */
describe('an apply between a decision and the entity set archived for it', () => {
  const SESSION_ID = 's-cohort-entities-window';

  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let clinicIdp: FakeIdentityProvider;
  let labIdp: FakeIdentityProvider;
  let decision: HandshakeDecision;
  /** Each node's boundary as its own evaluation of this exchange was taken under. */
  const decided = new Map<string, { policy: string; entities: string }>();
  /** The generation each officer applied inside their node's own window. */
  const applied = new Map<string, BoundaryApplied>();
  let bundleDir: string;
  let report: VerifyReport;

  const stepOf = (id: StepId) => report.steps.find((step) => step.id === id);

  beforeAll(async () => {
    clinicIdp = await startIdentityProvider({ displayName: 'Clinic identity' });
    labIdp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { clinic: clinicIdp.pack, 'lab-a': labIdp.pack },
      oidcClientSecrets: { clinic: 'the-consoles-secret', 'lab-a': 'the-consoles-secret' },
      sessionId: SESSION_ID,
      signedReceipts: true,
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');

    for (const peer of [clinic, lab]) {
      decided.set(peer.organization, {
        policy: peer.boundary.policyHash,
        entities: peer.boundary.engine.entityStore.hash,
      });
    }

    // The requester's window: its own evaluation answers, its officer's apply
    // lands, and only then does the handshake archive what was decided.
    const engine = clinic.boundary.engine;
    const evaluate = engine.evaluate.bind(engine);
    const requesterWindow = vi.spyOn(engine, 'evaluate').mockImplementation(async (args) => {
      const evaluation = await evaluate(args);
      if (!applied.has('clinic')) applied.set('clinic', await narrowTheClasses(clinic, clinicIdp));
      return evaluation;
    });

    // The responder's window: it archives first and decides afterwards, and the
    // passport check is what sits between the two.
    const verifyChain = lab.passports.verify.bind(lab.passports);
    const responderWindow = vi.spyOn(lab.passports, 'verify').mockImplementation(async (args) => {
      const checked = await verifyChain(args);
      if (!applied.has('lab-a')) applied.set('lab-a', await narrowTheClasses(lab, labIdp));
      return checked;
    });

    try {
      decision = await clinic.handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
      });
    } finally {
      requesterWindow.mockRestore();
      responderWindow.mockRestore();
    }

    for (const peer of [clinic, lab]) await peer.receipts.flush();

    bundleDir = await mkdtemp(join(tmpdir(), 'cohort-verify-entities-'));
    const assembled = await assembleBundle({
      hosts: [clinic.hostname, lab.hostname],
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher([clinic, lab]),
    });
    expect(assembled.problems).toEqual([]);

    const anchorDir = await mkdtemp(join(tmpdir(), 'cohort-anchor-entities-'));
    for (const peer of [clinic, lab]) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }
    const anchor: TrustAnchor = await loadTrustAnchor(anchorDir);
    report = await verifyBundle(bundleDir, { anchor });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await clinicIdp?.close();
    await labIdp?.close();
  });

  it('really opened the window: the entity set moved on both nodes and the meaning hash did not', () => {
    for (const peer of [clinic, lab]) {
      const was = decided.get(peer.organization) as { policy: string; entities: string };

      expect(applied.get(peer.organization)?.generation).toBe(1);
      expect(peer.boundary.engine.entityStore.hash).not.toBe(was.entities);
      // Which attribute classes exist is a fact about the dataset entity, not a
      // rule — so this apply moves the entity store and nothing else. That is what
      // makes the defect invisible to everything SUP-1380 and SUP-1402 fixed: the
      // hash a hello, a passport and a receipt carry is the same either way.
      expect(peer.boundary.policyHash).toBe(was.policy);
    }
  });

  it('still admits the exchange both sides decided before their applies', () => {
    expect(decision.outcome, decision.reason).toBe('ADMITTED');
    expect(decision.policyHash).toBe(decided.get('lab-a')?.policy);
  });

  it('archives, for each side, the entity set that side decided against', async () => {
    for (const peer of [clinic, lab]) {
      const evaluation = peer.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes['exchange.hash'] === decision.exchangeHash)
        .at(-1);
      const hex = hexDigest(decision.exchangeHash);
      const archived = JSON.parse(
        await readFile(join(bundleDir, BUNDLE.entities(peer.organization, hex)), 'utf8'),
      ) as never;

      // The receipt names the set that decided; the file is what a reader rebuilds
      // the store from. Reading the engine a second time at archive time put the
      // narrowed set in the file and left the receipt naming the one that decided.
      expect((await buildStore(archived)).hash).toBe(evaluation?.attributes['entities.hash']);
      expect(evaluation?.attributes['entities.hash']).toBe(decided.get(peer.organization)?.entities);
    }
  });

  it('replays: `verify` passes its Cedar step over a session two officers changed mid-handshake', () => {
    const lines = stepOf('cedar')?.findings.map((finding) => finding.line) ?? [];

    expect(stepOf('cedar')?.status, renderText(report, { verbose: true })).not.toBe('failed');
    // The sentence this issue exists for: `steps/cedar.ts` writes it when the file
    // it rebuilt the store from hashes to something other than the hash the
    // evaluation's receipt names.
    expect(
      lines.some((line) => line.includes('the archived entity set hashes to')),
      renderText(report, { verbose: true }),
    ).toBe(false);
    expect(lines, renderText(report, { verbose: true })).toContain(
      'Cedar decisions replayed: 2 of 2 reproduced from the archived requests and entity sets',
    );
    // Not VERIFIED, and for a reason that has nothing to do with this: the
    // requester's own Deployment Evidence is archived by whoever attested it, and
    // nobody attested the caller in a two-node session. Nothing is FAILED.
    expect(report.verdict, renderText(report, { verbose: true })).not.toBe('FAILED');
  });
});

/**
 * The officer's own sentence with one attribute class taken out of it, applied the
 * way the console applies it.
 *
 * Narrowing rather than raising the floor because only this slot lives in the
 * entity set. The proposal in flight asks for all three classes, so the narrowed
 * boundary would refuse it — which is the point: the decision was taken under the
 * set that permitted it, and the archive has to be of that set, or a reader
 * replays an admitted exchange against a boundary that forbids it.
 */
async function narrowTheClasses(peer: Peer, idp: FakeIdentityProvider): Promise<BoundaryApplied> {
  const officer = async (): Promise<string> =>
    await idp.token({ roles: ['officer'], preferredUsername: `${peer.organization}.officer` });

  const page = (await (
    await fetch(`${peer.nodeOrigin}/internal/console/boundary`, {
      headers: { accept: 'application/json', authorization: `Bearer ${await officer()}` },
    })
  ).json()) as ConsoleBoundary;
  const classes = page.slots.find((slot) => slot.id === 'classes')?.value.split(', ') ?? [];
  expect(classes.length).toBeGreaterThan(1);

  const response = await fetch(`${peer.nodeOrigin}/internal/console/boundary/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await officer()}` },
    body: JSON.stringify({
      slots: page.slots.map((slot) => (slot.id === 'classes' ? { ...slot, value: classes.slice(1).join(', ') } : slot)),
      // Pre-filled from the set in force and editable: the summary is the officer's
      // own reading of the rule and sits inside the hashed AST.
      summaries: Object.fromEntries(
        page.source
          .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
          .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
      ),
      baseGeneration: page.generation ?? 0,
      reason: 'a class left the catalogue while a handshake was in flight',
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as BoundaryApplied;
}

function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}
