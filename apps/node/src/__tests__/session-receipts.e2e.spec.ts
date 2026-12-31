import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { HandshakeDecision } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { CLINIC_PROPOSAL, Cohort, type Peer, readCommittedPack } from '../testing/index.js';

/**
 * A session's receipts, on both sides of a handshake — end to end
 * (ADR-010 §5.1, shape 2 of the CTO decision on SUP-1403).
 *
 * Two real pairs of containers over the real protocol. What the suite is for is
 * the claim the whole of §5.1 rests on: **every participant files its receipts
 * under the requester's session id**, which is what lets `verify --from` merge a
 * console-started session without five deployments having been configured with
 * one `COHORT_SESSION_ID`.
 *
 * Both halves of that are here — the requester files under the session it is
 * running, and the responder files under the id the hello carried — and so are
 * the two things that make it safe without the proof binding Q23 defers: an id is
 * held to a shape, and an id is held to one caller.
 */
describe('the receipts of a session', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;

  beforeAll(async () => {
    // Pharma as well as the pair, because one case is a *second* caller naming an
    // id the first is already filing under, and a caller a gate cannot verify
    // never reaches that check.
    cohort = await Cohort.start(['clinic', 'lab-a', 'pharma'], { signedReceipts: true });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  /**
   * The key ids every signature in one session's journal was made with.
   *
   * The journal is the append-only log the bundle's span files are derived from
   * (`<receipts>/<session>/journal/receipts.jsonl`), and each line carries the
   * compact JWS of one span. Its protected header is what a reader resolves the
   * signer by, so this is the same read `verify` does.
   */
  const journalKids = async (peer: Peer, sessionId: string): Promise<string[]> => {
    const path = join(peer.receiptsDirectory, sessionId, 'journal', 'receipts.jsonl');
    const text = await readFile(path, 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const { jws } = JSON.parse(line) as { jws: string };
        const header = JSON.parse(Buffer.from(jws.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
          kid?: string;
        };
        return header.kid ?? '';
      });
  };

  /** An id of the shape a node mints: `s-` and a ULID in Crockford base32. */
  const mint = (suffix: string): string => `s-${suffix.toUpperCase().padEnd(26, 'Z').slice(0, 26)}`;

  const initiate = async (requesterSessionId?: string): Promise<HandshakeDecision> => {
    const response = await fetch(`${clinic.nodeOrigin}/internal/handshake/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
        ...(requesterSessionId === undefined ? {} : { requesterSessionId }),
      }),
    });
    return (await response.json()) as HandshakeDecision;
  };

  const recordersOf = (peer: Peer): SessionRecorders => peer.node.get(SessionRecorders);

  /** The span names one session's store holds, on one node. */
  const spansOf = (peer: Peer, sessionId: string): string[] => {
    const session = recordersOf(peer).get(sessionId);
    return session === undefined ? [] : session.projection.receipts.map((receipt) => receipt.name);
  };

  describe('a handshake run as part of a session the requester minted', () => {
    const sessionId = mint('01JQ4Z8KPV');
    let decision: HandshakeDecision;

    beforeAll(async () => {
      decision = await initiate(sessionId);
      expect(decision.outcome).toBe('ADMITTED');
    }, 120_000);

    it('opens a store of its own on the requester, beside the bootstrap one', () => {
      const sessions = recordersOf(clinic).sessions.map((session) => session.sessionId);

      expect(sessions).toContain(sessionId);
      expect(sessions).toContain(clinic.sessionId);
      // Newest first, which is the order the receipts index serves so that a
      // reader taking the first entry resolves the newest session.
      expect(sessions[0]).toBe(sessionId);
    });

    it('files the requester’s own half under it, and not under the bootstrap session', () => {
      expect(spansOf(clinic, sessionId)).toContain(SPAN.handshakeOutcome);
      expect(spansOf(clinic, sessionId)).toContain(SPAN.handshakePolicyEvaluate);
      // The bootstrap store holds this deployment's start-up receipt and nothing
      // this handshake wrote.
      expect(spansOf(clinic, clinic.sessionId)).toContain(SPAN.policyLoaded);
      expect(spansOf(clinic, clinic.sessionId)).not.toContain(SPAN.handshakeOutcome);
    });

    /**
     * The claim itself. The responder had never heard of this id until the hello
     * carried it, and its own half of the exchange is filed under it.
     */
    it('files the responder’s half under the same id, which it learned from the hello', () => {
      const responder = recordersOf(lab).get(sessionId);

      expect(responder).toBeDefined();
      expect(spansOf(lab, sessionId)).toContain(SPAN.handshakeOutcome);
      expect(spansOf(lab, sessionId)).toContain(SPAN.passportVerify);
      expect(spansOf(lab, lab.sessionId)).not.toContain(SPAN.handshakeOutcome);
    });

    it('signs both sides’ spans with the one receipt key the deployment publishes', async () => {
      // One key per process and many stores (ADR-006 item 3): a reader merging two
      // sessions of one deployment checks both against the key `identity.json`
      // lists, and a second key would be a second document to find. Read off the
      // journals themselves, both stores on both nodes, because the claim is about
      // the signatures and not about how many directories exist.
      for (const peer of [clinic, lab]) {
        const published = peer.node.get(NodeIdentityService).document.keys.receipt.kid;
        const kids = new Set<string>();
        for (const session of [sessionId, peer.sessionId]) {
          for (const kid of await journalKids(peer, session)) kids.add(kid);
        }

        expect(kids.size).toBeGreaterThan(0);
        expect([...kids]).toEqual([published]);
      }
    });

    it('binds the exchange on both sides, so the interior of the arc files where the handshake did', () => {
      // The responder binds when it admits; the requester binds when it remembers
      // its own exchange. Both, because everything after the handshake — the
      // criteria, the PSI rounds, the result — resolves through `forExchange`, and
      // a bind on one side only files half an arc under the session and half under
      // the deployment's own store (CTO review of SUP-1403).
      expect(recordersOf(lab).forExchange(hexDigest(decision.exchangeHash)).sessionId).toBe(sessionId);
      expect(recordersOf(clinic).forExchange(hexDigest(decision.exchangeHash)).sessionId).toBe(sessionId);
    });
  });

  /**
   * The compatibility case, and it is required: a `0.1.8` gate picks five named
   * fields out of a hello and drops the rest, so a caller that sends none — every
   * requester before this version, and the bootstrap act — must be admitted and
   * filed under the responder's own `COHORT_SESSION_ID` exactly as before.
   */
  describe('a handshake run with no session id at all', () => {
    it('is admitted, and both sides file under their own bootstrap session', async () => {
      const before = recordersOf(lab).sessions.length;
      const decision = await initiate();

      expect(decision.outcome).toBe('ADMITTED');
      expect(recordersOf(lab).sessions.length).toBe(before);
      expect(spansOf(lab, lab.sessionId)).toContain(SPAN.handshakeOutcome);
      expect(spansOf(clinic, clinic.sessionId)).toContain(SPAN.handshakeOutcome);
    }, 120_000);
  });

  /**
   * The id is caller-chosen and sits outside the `HandshakeProve` binding until
   * Q23, so the two things that hold it are a shape and an owner.
   *
   * These cases drive Lab A's real gate with hand-built helloes, because the point
   * of each is a hello a well-behaved client would not send.
   */
  describe('an id the responder will not file under', () => {
    /**
     * A hello as the named caller's own node would send it, except for the field
     * under test.
     *
     * The key id and the policy signer have to be the caller's real ones: the gate
     * verifies the caller's evidence and its identity document before it looks at
     * anything else, so a fabricated key id is refused at `attestation.identity`
     * and never reaches the check these cases are about. The exchange hash may be
     * anything — it is compared at prove time, not here.
     */
    const helloTo = async (responder: Peer, caller: Peer, body: Record<string, unknown>): Promise<Response> =>
      await fetch(`${responder.gateOrigin}/a2a/handshake/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          callerHost: caller.hostname,
          callerKeyId: caller.node.get(NodeIdentityService).identityKid,
          callerPolicyHash: readCommittedPack(caller.organization).trust.boundary.evidenceDigest,
          callerPolicySigner: readCommittedPack(caller.organization).officer.kid,
          exchangeHash: `sha256/${'B'.repeat(43)}`,
          ...body,
        }),
      });

    /**
     * A malformed id is **dropped, not refused**: the field is a filing hint no
     * decision depends on, so a caller that sends nonsense gets the behaviour of a
     * caller that sent nothing. Refusing would also be a way to tell a `0.2.0`
     * responder from a `0.1.8` one by sending a bad id, which is a fingerprint
     * nobody needs to hand out.
     */
    it('drops one that is not s-<ULID>, and challenges the hello anyway', async () => {
      const before = recordersOf(lab).sessions.map((session) => session.sessionId);
      const response = await helloTo(lab, clinic, { requesterSessionId: '../escaped' });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ outcome: 'CHALLENGED' });
      // Nothing opened a store named after it, which is the thing a path segment
      // would have been dangerous for.
      expect(recordersOf(lab).sessions.map((session) => session.sessionId)).toEqual(before);
    });

    /**
     * Lab A is answering the Clinic under this id, so Pharma may not file under it:
     * two peers' receipts merged into one session would be a bundle whose spans
     * contradict each other and whose reader has no way to tell which half to
     * believe.
     */
    it('refuses an id a live session of another caller already holds', async () => {
      const response = await helloTo(lab, cohort.peer('pharma'), { requesterSessionId: mint('01JQ4Z8KPV') });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        outcome: 'BLOCKED',
        detail: expect.stringContaining('already in use by another caller'),
      });
    });

    /** And the same id from the caller that holds it is not a reuse at all. */
    it('lets the caller that holds it handshake again under it', async () => {
      const response = await helloTo(lab, clinic, { requesterSessionId: mint('01JQ4Z8KPV') });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ outcome: 'CHALLENGED' });
    });
  });
});
