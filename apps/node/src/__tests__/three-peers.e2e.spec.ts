import { SESSION_HEADER } from '@cohort-agent/gate';
import { SPAN } from '@cohort-agent/receipts';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLINIC_PROPOSAL, Cohort } from '../testing/index.js';

/**
 * The three outcomes of the storyboard, reproduced by five real nodes in one
 * process (SUP-1243 acceptance).
 *
 * The Clinic puts the same proposal to three laboratories and gets three
 * different answers, each decided where the design says it is decided:
 *
 *   Lab A  ADMITTED  — attested, digest approved, both engines permit
 *   Lab B  DECLINED  — attested, no intersection between the two boundaries
 *   Lab C  BLOCKED   — valid, fresh, hardware-bound evidence for a digest nobody approved
 *
 * Nothing here asserts an outcome a human wrote down: every one of them comes out
 * of the committed, officer-signed policy sets and packs, the real Cedar engine,
 * a real pinned TLS channel and a real ES256 handshake proof.
 */
/** Three base64url segments: what a token looks like, and what a receipt must never carry. */
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

describe('three peers, three outcomes', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c']);
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const propose = (peerOrganization: string, from = 'clinic') =>
    cohort.peer(from).handshake.initiate({
      peerOrganization,
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });

  describe('ADMITTED — Lab A', () => {
    it('admits the proposal, opens a session and names the passport it was admitted under', async () => {
      const decision = await propose('lab-a');
      expect(decision.outcome).toBe('ADMITTED');
      expect(decision.stage).toBe('boundary.admitted');
      expect(decision.sessionId).toMatch(/^[\w-]{20,}$/);
      expect(decision.passport?.exchangeHash).toBe(decision.exchangeHash);
      // The Clinic originates this exchange, so it is the root of its own chain, under the
      // bounds its officer signed into its pack (SUP-1247).
      expect(decision.passport?.depth).toBe(0);
      expect(decision.passport?.chainId).toBe(decision.passport?.jti);
      expect(decision.passport?.scope).toMatchObject({ kMin: 10, kMax: 20, roundingWidthMin: 20 });
      expect(decision.passport?.issuer).toBe(
        `spiffe://${cohort.peer('clinic').hostname}/cohort-agent/node/${cohort.peer('clinic').fake.evidenceDigestHex.slice(0, 12)}/i-01`,
      );
      expect(decision.passport?.audience).toBe(
        `spiffe://${cohort.peer('lab-a').hostname}/cohort-agent/node/${cohort.peer('lab-a').fake.evidenceDigestHex.slice(0, 12)}/i-01`,
      );
    });

    it('writes the passport receipts on both sides, with the chain as identifiers', async () => {
      const clinic = cohort.peer('clinic');
      const labA = cohort.peer('lab-a');
      await propose('lab-a');

      const issued = clinic.receipts.named(SPAN.passportIssue).at(-1);
      const verified = labA.receipts.named(SPAN.passportVerify).at(-1);
      expect(issued?.attributes['narrowing.ok']).toBe(true);
      expect(verified?.attributes['narrowing.ok']).toBe(true);
      // The chain, in the only form a receipt may carry it: identifiers and hashes, never a
      // token a reader of the bundle could present (ADR-006).
      expect(verified?.attributes['token.jti']).toBe(issued?.attributes['token.jti']);
      expect(verified?.attributes['token.chain_jti']).toEqual([issued?.attributes['token.jti']]);
      expect(verified?.attributes['token.scope_hash']).toBe(issued?.attributes['token.scope_hash']);
      const values = Object.values(verified?.attributes ?? {}).flatMap((value) =>
        Array.isArray(value) ? value : [value],
      );
      expect(values.filter((value) => typeof value === 'string' && COMPACT_JWS.test(value))).toEqual([]);
    });

    it('lets an admitted session reach the application endpoint', async () => {
      const decision = await propose('lab-a');
      const labA = cohort.peer('lab-a');
      const response = await fetch(`${labA.gateOrigin}/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SESSION_HEADER]: decision.sessionId ?? '' },
        body: JSON.stringify({ messageType: 'CohortCriteria' }),
      });
      // What this pins is that the gate let an admitted session through to the
      // node, and that what arrived there went through the inbound discipline:
      // a bare object is not an A2A envelope, so the node refuses it by naming
      // the rule rather than acknowledging a request it did nothing with
      // (SUP-1248). The gate relays the node's body under its own status code,
      // which is the gate's concern (SUP-1242).
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        accepted: false,
        reason: 'envelope-data-parts-only',
      });
      expect(labA.nodeRequests).toContain('/internal/a2a');
    });

    it('records the evaluation on both sides, with the policy that permitted it', async () => {
      const clinic = cohort.peer('clinic');
      const labA = cohort.peer('lab-a');
      await propose('lab-a');

      const requester = clinic.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes.side === 'requester');
      const responder = labA.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes.side === 'responder');

      expect(requester.at(-1)?.attributes['cedar.decision']).toBe('allow');
      expect(responder.at(-1)?.attributes['cedar.decision']).toBe('allow');
      expect(responder.at(-1)?.attributes['cedar.diagnostics']).toEqual(['clinic-aggregates']);
      // The two sides evaluated the same canonical request.
      expect(responder.at(-1)?.attributes['exchange.hash']).toBe(requester.at(-1)?.attributes['exchange.hash']);
    });

    it('records what it verified about the peer before it evaluated anything', async () => {
      const clinic = cohort.peer('clinic');
      await propose('lab-a');
      const digest = clinic.receipts.named('handshake.peer.digest').at(-1);
      expect(digest?.attributes['peer.observed_digest']).toBe(cohort.peer('lab-a').fake.evidenceDigestHex);
      expect(clinic.receipts.named('handshake.peer.evidence').at(-1)?.attributes['peer.signer_binding']).toContain(
        'hardware-bound',
      );
    });
  });

  describe('DECLINED — Lab B', () => {
    it("declines at the counter-proposal, decided by the Clinic's own passport ceiling", async () => {
      const decision = await propose('lab-b');
      expect(decision.outcome).toBe('DECLINED');
      expect(decision.stage).toBe('boundary.counter-proposal');
      expect(decision.counterProposal).toEqual({ minSampleSize: 50, roundingWidth: 20 });
      expect(decision.sessionId).toBeUndefined();
    });

    it('names the policies the engines decided by, from the signed sets', async () => {
      const clinic = cohort.peer('clinic');
      const labB = cohort.peer('lab-b');
      await propose('lab-b');

      // Leg 1: Lab B has no matching permit at k = 10, because its floor is 50.
      const labBDecision = labB.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes.side === 'responder');
      expect(labBDecision.at(-1)?.attributes['cedar.decision']).toBe('deny');
      expect(labBDecision.at(-1)?.attributes['cedar.diagnostics']).toEqual([]);

      // Leg 2: the Clinic forbids the counter-proposal through the passport ceiling.
      const clinicRound1 = clinic.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes.side === 'requester' && span.attributes.round === 1);
      expect(clinicRound1.at(-1)?.attributes['cedar.decision']).toBe('deny');
      expect(clinicRound1.at(-1)?.attributes['cedar.diagnostics']).toEqual(['within-passport-ceiling']);
    });

    it('does not admit a session anywhere', async () => {
      const labB = cohort.peer('lab-b');
      const decision = await propose('lab-b');
      expect(decision.sessionId).toBeUndefined();
      // The store itself, not a lookup of an id nobody was ever given: Lab B's
      // gate holds no session at all. An id the gate never issued is refused
      // whatever the store holds, so asking about one says nothing about it.
      expect(labB.sessions.live()).toEqual([]);
    });
  });

  describe('BLOCKED — Lab C', () => {
    it('blocks at the digest, before anything is sent', async () => {
      const decision = await propose('lab-c');
      expect(decision.outcome).toBe('BLOCKED');
      expect(decision.stage).toBe('attestation.digest');
      expect(decision.reason).toContain('digest.not-approved');
    });

    it("never reaches Lab C's gate or its node", async () => {
      const labC = cohort.peer('lab-c');
      const before = labC.nodeRequests.length;
      // Both windows are taken around this proposal alone. Lab C also calls the
      // Clinic further down, and as a requester it evaluates its own boundary
      // before it sends anything, so a count over the whole run would say what
      // the order of the cases is and not what this one proves.
      const spansBefore = labC.receipts.spans.length;
      await propose('lab-c');
      // The hello is never sent: the evidence and identity fetches happened, and
      // then the digest check refused, so Lab C saw two well-known reads and no
      // handshake at all.
      expect(labC.nodeRequests.slice(before)).toEqual([]);
      expect(
        labC.receipts.spans.slice(spansBefore).filter((span) => span.name === SPAN.handshakePolicyEvaluate),
      ).toEqual([]);
    });

    it('records which digest was observed and which the officer approved', async () => {
      const clinic = cohort.peer('clinic');
      await propose('lab-c');
      const digest = clinic.receipts.named('handshake.peer.digest').at(-1);
      expect(digest?.attributes['peer.observed_digest']).toBe(cohort.peer('lab-c').fake.evidenceDigestHex);
      expect(digest?.attributes['peer.expected_digests']).toContain(cohort.peer('lab-a').fake.evidenceDigestHex);
      expect(digest?.attributes['peer.observed_digest']).not.toBe(cohort.peer('lab-a').fake.evidenceDigestHex);
    });
  });

  describe('a BLOCKED peer cannot make an application endpoint answer', () => {
    it("is refused at the Clinic's gate when it calls in", async () => {
      const clinic = cohort.peer('clinic');
      const before = clinic.nodeRequests.filter((path) => path !== '/internal/identity').length;

      const decision = await propose('clinic', 'lab-c');
      expect(decision.outcome).toBe('BLOCKED');

      // Lab C's own pack approves the Clinic, so Lab C's outbound check passes
      // and it does send a hello. The Clinic's gate is what refuses it, and
      // nothing of that hello reaches the Clinic's node.
      expect(clinic.gateReceipts.named('handshake.outcome').at(-1)?.attributes.outcome).toBe('BLOCKED');
      expect(clinic.gateReceipts.named('handshake.outcome').at(-1)?.attributes.reason).toBe('digest.not-approved');
      expect(clinic.nodeRequests.filter((path) => path !== '/internal/identity').length).toBe(before);
    });

    it('gets 403 from the application endpoint, with no session', async () => {
      const clinic = cohort.peer('clinic');
      const response = await fetch(`${clinic.gateOrigin}/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageType: 'CohortCriteria' }),
      });
      expect(response.status).toBe(403);
    });

    it('gets 403 with a session id it made up', async () => {
      const clinic = cohort.peer('clinic');
      const response = await fetch(`${clinic.gateOrigin}/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SESSION_HEADER]: 'f'.repeat(32) },
        body: JSON.stringify({ messageType: 'CohortCriteria' }),
      });
      expect(response.status).toBe(403);
    });

    it("leaves the Clinic's node with nothing from Lab C to evaluate", async () => {
      const clinic = cohort.peer('clinic');
      const responderEvaluations = clinic.receipts
        .named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes.side === 'responder');
      expect(responderEvaluations).toHaveLength(0);
    });
  });

  /**
   * One pass, three laboratories, and the chain the Clinic still holds for each of them.
   *
   * The `LabRequest` that opens the data leg carries the chain its responder admitted, and the
   * Clinic reads it back out of the handshake by exchange **and peer**. Keyed on the exchange
   * alone it could not be read back at all: the proposal is one document for every laboratory of a
   * pass, so each handshake overwrote the one before it and every peer's lookup answered with the
   * last one's passport — a token addressed to another laboratory's workload (SUP-1399).
   */
  describe('what the Clinic holds after a pass', () => {
    it('answers each laboratory with the passport addressed to that laboratory', async () => {
      const clinic = cohort.peer('clinic');
      // The pass the driver makes, in pack order: Lab A admits, Lab B counter-proposes and is
      // refused by the Clinic's own ceiling, Lab C is blocked at its digest.
      const [labA, labB, labC] = [await propose('lab-a'), await propose('lab-b'), await propose('lab-c')];
      expect([labA.outcome, labB.outcome, labC.outcome]).toEqual(['ADMITTED', 'DECLINED', 'BLOCKED']);

      // One question, so one hash: Lab A's and Lab C's decisions name it, and Lab B's first round
      // was put under it before the counter-proposal raised it.
      const hash = labA.exchangeHash;
      expect(labC.exchangeHash).toBe(hash);

      // Each entry is the passport this node issued for that peer's workload, and the two are
      // different tokens. Decoded here because `aud` is the whole point: a passport is addressed to
      // the SVID of the deployment that was just attested (ADR-005 item 1).
      const audienceFor = (hostname: string): string | undefined => {
        const chain = clinic.handshake.presentedChain(hash, hostname);
        const leaf = chain?.at(-1);
        return leaf === undefined ? undefined : String(decodeJwt(leaf).aud);
      };
      expect(audienceFor(cohort.peer('lab-a').hostname)).toBe(cohort.peer('lab-a').svid);
      expect(audienceFor(cohort.peer('lab-b').hostname)).toBe(cohort.peer('lab-b').svid);

      // And Lab C has no entry at all: it was refused at the digest, so nothing was issued for it
      // and nothing is sendable to it — the fail-closed direction.
      expect(clinic.handshake.presentedChain(hash, cohort.peer('lab-c').hostname)).toBeUndefined();
    });
  });

  describe('determinism', () => {
    it('gives the same three outcomes every run', async () => {
      const first = [await propose('lab-a'), await propose('lab-b'), await propose('lab-c')];
      const second = [await propose('lab-a'), await propose('lab-b'), await propose('lab-c')];
      expect(first.map((decision) => decision.outcome)).toEqual(['ADMITTED', 'DECLINED', 'BLOCKED']);
      expect(second.map((decision) => decision.outcome)).toEqual(first.map((decision) => decision.outcome));
      expect(second.map((decision) => decision.stage)).toEqual(first.map((decision) => decision.stage));
      expect(second.map((decision) => decision.exchangeHash)).toEqual(first.map((decision) => decision.exchangeHash));
    });
  });

  describe('the discovery documents', () => {
    it('serves the identity document the node signed, unauthenticated, over the pinned channel', async () => {
      const labA = cohort.peer('lab-a');
      const response = await fetch(`${labA.gateOrigin}/.well-known/cohort-agent/identity.json`);
      expect(response.status).toBe(200);
      const document = (await response.json()) as Record<string, unknown>;
      expect(document.hostname).toBe(labA.hostname);
      expect(document.evidenceDigest).toBe(labA.fake.evidenceDigestHex);
      // The stable SPIFFE id, which is what the Cedar principal is.
      expect(document.spiffeId).toBe(
        `spiffe://${labA.hostname}/cohort-agent/node/${labA.fake.evidenceDigestHex.slice(0, 12)}`,
      );
      // The private halves never leave the node's process.
      const keys = document.keys as {
        identity: { jwk: Record<string, unknown> };
        receipt: { jwk: Record<string, unknown> };
      };
      expect(keys.identity.jwk.d).toBeUndefined();
      expect(keys.receipt.jwk.d).toBeUndefined();
    });

    it('serves an Agent Card that advertises JSON-RPC over HTTPS only', async () => {
      const response = await fetch(`${cohort.peer('lab-a').gateOrigin}/.well-known/agent-card.json`);
      const card = (await response.json()) as Record<string, unknown>;
      expect(card.preferredTransport).toBe('JSONRPC');
      expect(String(card.url).startsWith('https://')).toBe(true);
    });

    it('writes policy.loaded before anything else', async () => {
      const first = cohort.peer('lab-a').receipts.spans[0];
      expect(first?.name).toBe(SPAN.policyLoaded);
      expect(first?.attributes['policy.hash']).toMatch(/^sha256\//);
    });
  });
});
