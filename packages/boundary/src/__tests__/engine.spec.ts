import { beforeAll, describe, expect, it } from 'vitest';

import { exchangeHash } from '../authzen.js';
import { proposeCounter } from '../counter-proposal.js';
import { applyCounterProposal, type BoundaryEngine } from '../engine.js';
import { BoundaryError } from '../errors.js';
import type { PolicyReceiptSpan, PolicyReceipts } from '../receipts.js';
import { exchangeRequest, loadBoundary, readPack } from './fixtures.js';

/** Keeps the spans an evaluation writes, so a test can read what it recorded. */
class RecordingReceipts implements PolicyReceipts {
  readonly spans: PolicyReceiptSpan[] = [];

  emit(span: PolicyReceiptSpan): void {
    this.spans.push(span);
  }
}

/**
 * The storyboard's decisions as golden tests (ADR-007 item 3). Every expectation
 * here is a line the video puts on screen, and every one of them is produced by
 * the real Cedar engine over the committed, officer-signed policy sets.
 */
describe('boundary engine over the committed policy sets', () => {
  let clinic: BoundaryEngine;
  let labA: BoundaryEngine;
  let labB: BoundaryEngine;

  beforeAll(async () => {
    [clinic, labA, labB] = await Promise.all([loadBoundary('clinic'), loadBoundary('lab-a'), loadBoundary('lab-b')]);
  });

  // `request` is deliberately `unknown`: several cases here hand the engine a
  // request the schema does not describe, which is the point of them.
  const responder = (engine: BoundaryEngine, request: unknown) =>
    engine.evaluate({ request, side: 'responder', round: 0 });
  const requester = (engine: BoundaryEngine, request: unknown, round = 0) =>
    engine.evaluate({ request, side: 'requester', round });

  describe('ADMITTED — Lab A', () => {
    it('permits the proposal both sides evaluate', async () => {
      const request = exchangeRequest();
      expect((await responder(labA, request)).decision).toBe('permit');
      expect((await requester(clinic, request)).decision).toBe('permit');
    });

    it('names the policy that permitted it, from the signed set', async () => {
      expect((await responder(labA, exchangeRequest())).determiningPolicies).toEqual(['clinic-aggregates']);
    });
  });

  describe('DECLINED — Lab B, leg 1: the proposal', () => {
    it('yields no matching permit at k = 10, because Lab B requires 50', async () => {
      const result = await responder(labB, exchangeRequest({ minSampleSize: 10 }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual([]);
      expect(result.authzen.context.reason_user.en).toBe('No boundary policy permits the proposed exchange.');
    });
  });

  describe('DECLINED — Lab B, leg 2: the counter-proposal', () => {
    it("is the smallest round sample size Lab B's own boundary permits", async () => {
      const counter = await proposeCounter({ engine: labB, request: exchangeRequest({ minSampleSize: 10 }) });
      expect(counter).toEqual({ minSampleSize: 50, roundingWidth: 20 });
    });

    it("is what Lab B permits once the requester's passport scope is set aside", async () => {
      // The passport ceiling is the requester's constraint on its own
      // delegation, so Lab B's own boundary is what decides the counter-proposal;
      // the Clinic then judges it against the scope it was actually delegated.
      expect((await responder(labB, exchangeRequest({ minSampleSize: 50, passportKMax: 50 }))).decision).toBe('permit');
    });

    it('is forbidden by the Clinic through the passport ceiling', async () => {
      const result = await requester(clinic, exchangeRequest({ minSampleSize: 50 }), 1);
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual(['within-passport-ceiling']);
    });

    it('would be permitted by the Clinic without the passport forbids, which is why they are policy', async () => {
      // The clinic's own floor is 10, so 50 clears it: without
      // `within-passport-ceiling` nothing in the set refuses the counter-proposal
      // and the DECLINED scene would have no second leg (ADR-003, context).
      const permittedByFloorAlone = exchangeRequest({ minSampleSize: 50, passportKMax: 100 });
      expect((await requester(clinic, permittedByFloorAlone, 1)).decision).toBe('permit');
    });

    it('records every probe as a probe, with an id of its own', async () => {
      const receipts = new RecordingReceipts();
      await proposeCounter({ engine: labB, request: exchangeRequest({ minSampleSize: 10 }), receipts });

      // 20 and 25 are refused by Lab B's floor of 50, so the ladder reaches 50
      // after two refusals. All three are probes and none of them is the
      // round-1 decision — they carry a widened passport scope, and `verify`
      // must not read that as a claim about the passport.
      expect(receipts.spans).toHaveLength(3);
      for (const span of receipts.spans) {
        expect(span.attributes.side).toBe('responder-probe');
        expect(span.attributes.probe).toBe(true);
      }
      expect(receipts.spans.map((span) => span.attributes['evaluation.id'])).toEqual([
        'lab-b:responder-probe:0:k20',
        'lab-b:responder-probe:1:k25',
        'lab-b:responder-probe:2:k50',
      ]);
      // Each probe is a different request, so each has its own exchange hash and
      // `verify` can replay them one by one.
      expect(new Set(receipts.spans.map((span) => span.attributes['exchange.hash'])).size).toBe(3);
    });

    it('offers nothing when no round number on the ladder would be permitted', async () => {
      // Raw records are forbidden whatever the sample size is, so raising k
      // cannot help and the responder must not pretend otherwise.
      const counter = await proposeCounter({ engine: labB, request: exchangeRequest({ rawRecords: true }) });
      expect(counter).toBeUndefined();
    });
  });

  describe('the structural forbids', () => {
    it('forbids raw records', async () => {
      const result = await responder(clinic, exchangeRequest({ rawRecords: true }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual(['clinic-no-raw-records']);
    });

    it('forbids free text', async () => {
      const result = await responder(clinic, exchangeRequest({ freeText: true }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual(['clinic-no-free-text']);
    });

    it('forbids a sample size under the delegated floor', async () => {
      const result = await responder(clinic, exchangeRequest({ minSampleSize: 5, passportKMin: 10 }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toContain('within-passport-floor');
    });

    it('yields no permit for an attribute class the dataset does not carry', async () => {
      const result = await responder(clinic, exchangeRequest({ attributeClasses: ['dx.c50', 'genome.wgs'] }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual([]);
    });

    it('yields no permit for an output kind the policy does not name', async () => {
      const result = await responder(clinic, exchangeRequest({ outputKind: 'psi-cardinality' }));
      expect(result.decision).toBe('deny');
      expect(result.determiningPolicies).toEqual([]);
    });
  });

  describe('fail-closed pre-checks', () => {
    it('refuses a principal that is not in the entity store, which Cedar alone would allow', async () => {
      const request = exchangeRequest();
      const unknown = {
        ...request,
        subject: { ...request.subject, id: 'spiffe://stranger.example.org/cohort-agent/node/000000000000' },
      };
      await expect(responder(clinic, unknown)).rejects.toMatchObject({ stage: 'principal-missing' });
    });

    it("refuses Lab C's patched deployment as a principal, because no pack approves that digest", async () => {
      // The pack approves one digest per organization and Lab C serves another,
      // so its principal is not an entity anywhere. Attestation blocks it and
      // the engine would too: the two refusals read the same list.
      const request = exchangeRequest();
      const patched = readPack('lab-c').trust.boundary.evidenceDigest;
      const approved = readPack('clinic').trust.boundary.evidenceDigest;
      expect(patched).not.toBe(approved);
      const labC = {
        ...request,
        subject: {
          ...request.subject,
          id: `spiffe://lab-c.conf-apps.superprotocol.dev/cohort-agent/node/${patched.slice(0, 12)}`,
        },
      };
      await expect(responder(clinic, labC)).rejects.toMatchObject({ stage: 'principal-missing' });

      // The same organization running the *approved* version is a principal the
      // store knows, so the refusal is about the deployment and not the peer.
      const honest = {
        ...request,
        subject: {
          ...request.subject,
          id: `spiffe://lab-c.conf-apps.superprotocol.dev/cohort-agent/node/${approved.slice(0, 12)}`,
        },
      };
      expect((await responder(clinic, honest)).decision).toBe('permit');
    });

    it('refuses a resource that is not in the entity store', async () => {
      const request = exchangeRequest();
      const unknown = { ...request, resource: { type: 'dataset' as const, id: 'someone-elses-records' } };
      await expect(responder(clinic, unknown)).rejects.toMatchObject({ stage: 'resource-missing' });
    });

    it('refuses a request the published schema does not describe', async () => {
      const request = exchangeRequest();
      const broken = { ...request, context: { ...request.context, minSampleSize: 'ten' } };
      await expect(responder(clinic, broken)).rejects.toMatchObject({ stage: 'request-schema' });
    });

    it('refuses an unknown action name rather than mapping it by rule', async () => {
      const request = exchangeRequest();
      const broken = { ...request, action: { name: 'exfiltrate' } };
      await expect(responder(clinic, broken)).rejects.toMatchObject({ stage: 'request-schema' });
    });

    it('reports every pre-check failure as a BoundaryError and never as a decision', async () => {
      const request = exchangeRequest();
      await expect(
        responder(clinic, { ...request, resource: { type: 'dataset' as const, id: 'someone-elses-records' } }),
      ).rejects.toBeInstanceOf(BoundaryError);
    });
  });

  describe('determinism and receipts', () => {
    it('gives the same answer and the same hashes on repeated evaluation', async () => {
      const request = exchangeRequest();
      const first = await responder(labA, request);
      const second = await responder(labA, request);
      expect(second.decision).toBe(first.decision);
      expect(second.exchangeHash).toBe(first.exchangeHash);
      expect(second.policyHash).toBe(first.policyHash);
      expect(second.entitiesHash).toBe(first.entitiesHash);
    });

    it('hashes the AuthZEN request, not the Cedar request derived from it', async () => {
      const request = exchangeRequest();
      expect((await responder(labA, request)).exchangeHash).toBe(await exchangeHash(request));
    });

    it('emits one handshake.policy.evaluate receipt per evaluation, with the engine facts', async () => {
      const receipts = new RecordingReceipts();
      const result = await labA.evaluate({ request: exchangeRequest(), side: 'responder', round: 0, receipts });
      expect(receipts.spans).toHaveLength(1);
      expect(receipts.spans[0]?.name).toBe('handshake.policy.evaluate');
      expect(receipts.spans[0]?.attributes).toMatchObject({
        'exchange.hash': result.exchangeHash,
        'policy.hash': result.policyHash,
        'entities.hash': result.entitiesHash,
        'cedar.decision': 'allow',
        'cedar.lang_version': '4.7',
        side: 'responder',
        round: 0,
        probe: false,
      });
    });
  });

  describe('counter-proposals', () => {
    it('may raise minSampleSize and roundingWidth', () => {
      const raised = applyCounterProposal(exchangeRequest(), { minSampleSize: 50, roundingWidth: 20 });
      expect(raised.context.minSampleSize).toBe(50);
    });

    it('may not lower them', () => {
      expect(() =>
        applyCounterProposal(exchangeRequest({ minSampleSize: 50 }), { minSampleSize: 10, roundingWidth: 20 }),
      ).toThrow(/only raise minSampleSize/);
    });

    it('may not lower the rounding width', () => {
      expect(() => applyCounterProposal(exchangeRequest(), { minSampleSize: 10, roundingWidth: 5 })).toThrow(
        /only raise roundingWidth/,
      );
    });

    it('changes the exchange hash, so the two sides cannot confuse the rounds', async () => {
      const original = exchangeRequest();
      const raised = applyCounterProposal(original, { minSampleSize: 50, roundingWidth: 20 });
      expect(await exchangeHash(raised)).not.toBe(await exchangeHash(original));
    });
  });
});
