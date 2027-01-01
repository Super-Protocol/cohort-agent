import { hexDigest, type IdentityDocument } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ConsoleSessionTemplate,
  NodeSessionState,
  PublicNodeStatus,
  SessionList,
  SessionStart,
  SessionStopped,
  SignedSession,
} from '@cohort-agent/schemas';
import { signedSessionSchema } from '@cohort-agent/schemas';
import { importJWK, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import {
  CLINIC_DATASET,
  LAB_A_DATASET,
  LAB_A_SHARED_WITH_CLINIC,
  PHARMA_BRIEF,
} from '../agent/__tests__/local-records.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import type { SessionProjection } from '../session/session-projection.service.js';
import {
  CLINIC_PROPOSAL,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  startIdentityProvider,
} from '../testing/index.js';

/**
 * A session an operator started from the console — end to end (ADR-010 §5.1).
 *
 * Three real pairs of containers, a real identity provider beside the sponsor and
 * the real arc: Pharma starts a session with parameters, the Clinic reads its own
 * notes, Lab A supplies the missing attribute class through a private set
 * intersection, and a range comes back. Every step is the real one — the operator
 * token, the minted id, the organization signing key over `sessions/<id>.json`,
 * the receipt stores, the published index and the close of an agreement.
 *
 * What the suite is for is the claim §5.1 rests on, from the console end: **a
 * session is signed state, and every participant files its receipts under the
 * requester's id.** The id is minted here, travels in the hello to two other
 * organizations, and comes back on the console's own list as a row with what this
 * node knows about it.
 */
describe('a session started from the operator console', () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;
  let labA: Peer;
  let idp: FakeIdentityProvider;
  let started: SessionStart;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Pharma identity' });
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a'], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
      // The sponsor alone: a session is started on the node that asks, and the
      // Clinic's console below is the deployment with no provider at all — which
      // is the read-only product of ADR-009 and has to keep working (§7.4).
      identityProviders: { pharma: idp.pack },
      oidcClientSecrets: { pharma: 'the-dashboards-secret' },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');
    labA = cohort.peer('lab-a');

    const response = await post(pharma, '/internal/console/sessions', { requestedBy: 'operator' }, await operator());
    expect(response.status).toBe(202);
    started = (await response.json()) as SessionStart;
    expect(started.accepted).toBe(true);

    // The act runs off the request; the suite waits for it so the nodes are not
    // torn down mid-handshake, then for the Clinic's agent to settle.
    await pharma.driver.opening;
    await clinic.sessionState.quiet();
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const operator = (): Promise<string> => idp.token({ roles: ['operator'], preferredUsername: 'p.operator' });
  const viewer = (): Promise<string> => idp.token({ roles: ['viewer'] });

  const post = async (peer: Peer, path: string, body: unknown, token?: string): Promise<Response> =>
    await fetch(`${peer.nodeOrigin}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });

  const get = async <T>(peer: Peer, path: string, token?: string): Promise<T> => {
    const response = await fetch(`${peer.nodeOrigin}${path}`, {
      headers: { accept: 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
    });
    expect(response.status, `${peer.organization} ${path}`).toBe(200);
    return (await response.json()) as T;
  };

  /** What a peer publishes at its gate, which is what a reader of the receipts has. */
  const published = async <T>(peer: Peer, path: string): Promise<T> => {
    const response = await fetch(`${peer.gateOrigin}${path}`);
    expect(response.status, `${peer.organization} ${path}`).toBe(200);
    return (await response.json()) as T;
  };

  const spansOf = (peer: Peer, sessionId: string): string[] => {
    const session = peer.node.get(SessionRecorders).get(sessionId);
    return session === undefined ? [] : session.projection.receipts.map((receipt) => receipt.name);
  };

  describe('the start', () => {
    it('mints s-<ulid> and answers with the hash of the parameters it was started with', () => {
      expect(started.sessionId).toMatch(/^s-[0-9A-HJKMNP-TV-Z]{26}$/);
      // Not `COHORT_SESSION_ID`: the bootstrap session is this deployment's own and
      // a console-started session is one of its own.
      expect(started.sessionId).not.toBe(pharma.sessionId);
      expect(started.parametersHash).toMatch(/^sha256\//);
      expect(started.asking).toEqual(['Clinic']);
    });

    it('records session.started in that session’s store, and the rail reads it there', async () => {
      const span = pharma.node
        .get(SessionRecorders)
        .get(started.sessionId)
        ?.projection.receipts.find((receipt) => receipt.name === SPAN.sessionStarted);
      expect(span).toBeDefined();

      // And the Session Room's own stream is this session's, because it is the one
      // in force: a rail that kept showing the bootstrap act while an operator
      // watched the session they had just started would be the wrong rail.
      const stream = await get<{ sessionId: string; receipts: { name: string }[] }>(
        pharma,
        '/internal/session/receipts',
        await viewer(),
      );
      expect(stream.sessionId).toBe(started.sessionId);
      expect(stream.receipts.map((receipt) => receipt.name)).toContain(SPAN.sessionStarted);

      // The subject hash on the receipt is the one the console serves at `whoami`,
      // which is what makes "this session was started by the person on that
      // screen" checkable without a name being published anywhere.
      const who = (await get<{ subjectHash: string }>(pharma, '/internal/console/whoami', await viewer())).subjectHash;
      expect(who).toMatch(/^sha256\//);
    });

    it('publishes sessions/<id>.json, signed by the key identity.json publishes', async () => {
      const signed = signedSessionSchema.parse(
        await published<SignedSession>(
          pharma,
          `/.well-known/cohort-agent/receipts/${started.sessionId}/sessions/${started.sessionId}.json`,
        ),
      );

      expect(signed.session).toMatchObject({
        sessionId: started.sessionId,
        organization: 'pharma',
        parametersHash: started.parametersHash,
        generation: 0,
      });
      // The parameters the act actually ran with: the signed brief's own, because
      // this start named none.
      expect(signed.session.parameters.peerOrganizations).toEqual(['clinic']);
      expect(signed.session.parameters.outputKind).toBe('range');

      // And the signature verifies against the signing key the deployment
      // publishes — the same routine a reader of the bundle runs over the applied
      // policy set and the settings document beside it.
      const identity = await published<IdentityDocument>(pharma, '/.well-known/cohort-agent/identity.json');
      const key = identity.keys.signing;
      expect(key?.kid).toBe(signed.session.signerKid);
      await expect(jwtVerify(signed.signature, await importJWK(key?.jwk as never, 'ES256'))).resolves.toBeDefined();
    });
  });

  describe('the id on every participant’s receipts', () => {
    it('is the store the requester filed its own half in', () => {
      expect(spansOf(pharma, started.sessionId)).toContain(SPAN.handshakeOutcome);
      expect(spansOf(pharma, started.sessionId)).toContain(SPAN.egressMessage);
      // The bootstrap store holds this deployment's start-up receipt and nothing
      // this session wrote.
      expect(spansOf(pharma, pharma.sessionId)).toContain(SPAN.policyLoaded);
      expect(spansOf(pharma, pharma.sessionId)).not.toContain(SPAN.handshakeOutcome);
    });

    it('is the store the Clinic filed its half in, having learnt it from the hello', () => {
      expect(spansOf(clinic, started.sessionId)).toContain(SPAN.handshakeOutcome);
      // And the interior of the arc followed the handshake: the agent's own steps
      // are in the same store, resolved by the exchange the criteria named.
      expect(spansOf(clinic, started.sessionId)).toContain(SPAN.agentConclusion);
      expect(spansOf(clinic, clinic.sessionId)).not.toContain(SPAN.agentConclusion);
    });

    it('reaches the laboratory the Clinic brought in mid-arc', () => {
      // Lab A was never asked by the sponsor: the Clinic delegated to it while
      // answering, and the leg announced the session it was answering. Without
      // that, one participant of this session would be filing under its own
      // `COHORT_SESSION_ID` and `verify --from` would merge two of the three parts.
      expect(spansOf(labA, started.sessionId)).toContain(SPAN.handshakeOutcome);
      expect(spansOf(labA, started.sessionId)).toContain(SPAN.psiRun);
    });

    it('does not publish a store a caller opened but never agreed anything on', async () => {
      // A store opens when a caller's prove names an id, before this node has
      // agreed to anything, so an attested peer could otherwise fill the published
      // index — whose first entry is what `verify --from` resolves to — with
      // sessions nobody agreed to. Driven here through the registry itself,
      // because what it takes on the wire is a well-formed prove per id.
      const unagreed = 's-01JQ4Z8KPVZZZZZZZZZZZZZZZY';
      const opened = await pharma.node.get(SessionRecorders).open(unagreed);
      opened.receipts.emit({
        name: SPAN.handshakeOutcome,
        attributes: { outcome: 'DECLINED', stage: 'boundary.responder', 'peer.hostname': clinic.hostname },
      });

      const index = await published<{ sessions: string[] }>(pharma, '/.well-known/cohort-agent/receipts/');
      const status = await published<PublicNodeStatus>(pharma, '/public/status');
      const list = await get<SessionList>(pharma, '/internal/console/sessions', await viewer());

      expect(index.sessions).not.toContain(unagreed);
      expect(status.sessions?.map((session) => session.id)).not.toContain(unagreed);
      // Nor is it the session in force: a peer must not be able to move this
      // node's own board onto a session it opened and never agreed anything on.
      expect(status.sessionId).toBe(started.sessionId);
      // The operator's own list does show it: a refusal is a receipt like any
      // other, and whoever runs this node should see a peer opening sessions on it.
      expect(list.sessions.map((session) => session.id)).toContain(unagreed);
    });

    it('is what each node publishes, newest first', async () => {
      for (const peer of [pharma, clinic, labA]) {
        const index = await published<{ sessions: string[] }>(peer, '/.well-known/cohort-agent/receipts/');
        // Newest first is what `verify --from` with no `--session` resolves by,
        // so the session that started most recently is the one the no-argument
        // form assembles.
        expect(index.sessions.at(0)).toBe(started.sessionId);
        expect(index.sessions).toContain(peer.sessionId);
      }
    });
  });

  /**
   * The two numbers of the perimeter frame that no span carries: how many notes the
   * agent read, and what the intersection returned (SUP-1249, SUP-1284). Both are
   * the node's own state, so nothing routes them to a session but the call site
   * that states them — and a call site writing into the projection it was injected
   * with files them under the bootstrap session however this arc was started, which
   * is a count on the frame of a session that did nothing and missing from the frame
   * of the session holding the receipts it belongs to (SUP-1434).
   */
  describe('the perimeter counts this arc produced', () => {
    /** The Clinic's synthetic corpus, every note of it read (`data/synthetic/clinic-records`). */
    const CLINIC_NOTES_READ = 120;

    const projectionOf = (peer: Peer, sessionId: string): SessionProjection | undefined =>
      peer.node.get(SessionRecorders).get(sessionId)?.projection;

    it('are on the session the exchange belongs to, and not on the bootstrap one', () => {
      const session = projectionOf(clinic, started.sessionId);
      const bootstrap = projectionOf(clinic, clinic.sessionId);

      // The Clinic read its notes answering *this* session's criteria, and brought
      // Lab A in for the attribute class those notes do not record — so both numbers
      // belong beside the `agent.tool.call` and `psi.run` receipts, which are here.
      expect(session?.inside.get('note')).toBe(CLINIC_NOTES_READ);
      expect(session?.psiMatches).toBe(LAB_A_SHARED_WITH_CLINIC);

      // And neither is on the store that holds this deployment's start-up and nothing
      // of this session: the bootstrap projection *is* the session's on a node whose
      // console nobody touches, which is what hid this until a session was started.
      expect(bootstrap?.inside.has('note')).toBe(false);
      expect(bootstrap?.psiMatches).toBeNull();
    });

    it('is what the Clinic’s own session document reports', async () => {
      const document = await get<NodeSessionState>(clinic, '/internal/session');

      // `/internal/session` is the session in force, which on the Clinic is the one
      // the sponsor's hello named: the frame its operator reads is this session's.
      expect(document.sessionId).toBe(started.sessionId);
      expect(document.perimeter?.inside).toContainEqual({
        kind: 'note',
        label: 'Clinical notes read',
        count: CLINIC_NOTES_READ,
      });
      expect(document.perimeter?.psiMatches).toBe(LAB_A_SHARED_WITH_CLINIC);
    });
  });

  describe('the console’s own list', () => {
    it('is many rows, each with what this node knows about that session', async () => {
      const list = await get<SessionList>(pharma, '/internal/console/sessions', await viewer());
      const row = list.sessions.find((session) => session.id === started.sessionId);

      expect(list.sessions.length).toBeGreaterThan(1);
      expect(row).toMatchObject({
        participants: ['Pharma', 'Clinic'],
        // Two ADMITTED decisions, which is this node's own count and not the
        // session's: the sponsor's handshake to the Clinic, and the Clinic's own
        // handshake back to deliver the result, both of them part of this session
        // and both decided here.
        outcomes: { admitted: 2, declined: 0, blocked: 0 },
        parametersHash: started.parametersHash,
      });
      // What the session produced, as it crossed this node's boundary: a range.
      expect(row?.end).toBe('range');
      // The bootstrap row is still there, and it has no parameters of its own —
      // it ran the signed brief, not an operator's statement of it.
      const bootstrap = list.sessions.find((session) => session.id === pharma.sessionId);
      expect(bootstrap).toBeDefined();
      expect(bootstrap).not.toHaveProperty('parametersHash');
    });

    it('is a row on the Clinic too, about its own half of the same session', async () => {
      const list = await get<SessionList>(clinic, '/internal/console/sessions');
      const row = list.sessions.find((session) => session.id === started.sessionId);

      // The Clinic did not start this session and signed no document for it, so it
      // reports no parameters hash: what the session was started with is the
      // sponsor's statement, and a second answer to it would be an invention.
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty('parametersHash');
      // Whom the Clinic's own half of this session involved: the sponsor that
      // asked and the three laboratories its pack names, which it put the same
      // proposal to. Only Lab A is running here, so the other two are outcomes
      // this node reached about a deployment that was not there — recorded, like
      // every other outcome, and in no decision bucket (ADR-003).
      expect(row?.participants).toEqual(['Clinic', 'Pharma', 'Lab A', 'Lab B', 'Lab C']);
    });
  });

  describe('what a peer may see of it', () => {
    it('lists the open sessions on the public status, with ids and windows only', async () => {
      const status = await published<PublicNodeStatus>(pharma, '/public/status');
      const session = status.sessions?.find((entry) => entry.id === started.sessionId);

      expect(session).toBeDefined();
      expect(Date.parse(session?.startedAt ?? '')).not.toBeNaN();
      expect(session).not.toHaveProperty('stoppedAt');
      // The document itself is about the session in force, which is this one: one
      // node holds several sessions and a peer's board draws one card per
      // organization, so the newest session with a receipt in it is the one its
      // handshakes and crossings are read from.
      expect(status.sessionId).toBe(started.sessionId);
      expect(Object.keys(session ?? {}).sort()).toEqual(['id', 'startedAt']);
    });
  });

  describe('a parameter the signed set makes uncheckable', () => {
    it('refuses an attribute class the signed entity set does not declare, naming the field', async () => {
      const response = await post(
        pharma,
        '/internal/console/sessions',
        {
          requestedBy: 'operator',
          parameters: {
            peerOrganizations: ['clinic'],
            attributeClasses: ['genome.sequence'],
            outputKind: 'range',
            criteria: [{ id: 'dx.primary', op: 'eq', value: 'c50' }],
          },
        },
        await operator(),
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        status: 'uncheckable',
        field: 'parameters.attributeClasses',
      });
    });

    it('refuses a peer the pack does not approve, naming the field', async () => {
      const response = await post(
        pharma,
        '/internal/console/sessions',
        {
          requestedBy: 'operator',
          parameters: {
            peerOrganizations: ['lab-z'],
            attributeClasses: ['dx.c50'],
            outputKind: 'range',
            criteria: [{ id: 'dx.primary', op: 'eq', value: 'c50' }],
          },
        },
        await operator(),
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'parameters.peerOrganizations' });
    });

    it('refuses a viewer’s start before it reads the body at all', async () => {
      const response = await post(pharma, '/internal/console/sessions', { requestedBy: 'operator' }, await viewer());

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ requiredRole: 'operator', role: 'viewer' });
    });

    /**
     * And the same viewer reads what a start would be built out of (SUP-1420).
     *
     * The split §1.4 draws: a viewer sees the question this organization would ask
     * and no control to ask it. The template is not the data-source list — nothing
     * in it sits behind a control, every field is already in the signed pack or the
     * set in force, and a viewer reads both elsewhere on this surface — so sending
     * them to a door their sign-in is working at would be the console inventing a
     * role split the node does not have (CTO review of PR #132).
     */
    it('serves a viewer what a start may be built out of, and it is what the start is checked against', async () => {
      const template = await get<ConsoleSessionTemplate>(pharma, '/internal/console/sessions/template', await viewer());

      // The brief's own question, which is what a start that names no parameters
      // runs with — and the hash the first start of this suite answered with.
      expect(template.parameters).toEqual(pharma.pharmaAgent.parameters);
      expect(template.attributeClasses).toEqual(pharma.boundary.attributeClasses);
      // Every peer the brief addresses is one the form may offer, which is the
      // invariant that keeps the pre-filled question from being refused on sight.
      expect(template.peers.map((peer) => peer.organization)).toEqual(
        expect.arrayContaining(template.parameters?.peerOrganizations ?? []),
      );
      expect(template.peers.find((peer) => peer.organization === 'clinic')?.displayName).toBe('Clinic');
      /* The two facts the screen states rather than asks: the brief's floor, and
         the passport scope that bounds `k` — `sessionParametersSchema` has a field
         for neither. Both values are the committed sponsor pack's
         (`policies/pharma`), like every other number this suite asserts. */
      expect(template.minSampleSize).toBe(pharma.pharmaAgent.brief.minSampleSize);
      expect(template.passportScope).toEqual({ kMin: 10, kMax: 20 });
      /* And every criterion it offers is one the vocabulary names, which is the
         fourth thing a start is checked against. That the catalogue and the
         checker cannot disagree is asserted where both are in one process
         (`console-sessions.spec.ts`); what this pins is that a **viewer** gets the
         whole document and not a door. */
      expect(template.criteria.map((criterion) => criterion.id)).toContain('dx.primary');
      expect(template.criteria.every((criterion) => criterion.values.length > 0)).toBe(true);
    });
  });

  describe('the stop', () => {
    it('closes the agreements of that session and records one end to it', async () => {
      // The agreement Pharma holds for this session is the Clinic's return leg: the
      // Clinic opened an exchange of its own to deliver the result, and announced
      // the session it was answering, so Pharma's own store has it under this id.
      const admitted = pharma.node.get(AdmittedExchangeStore);
      const recorders = pharma.node.get(SessionRecorders);
      const mine = admitted
        .live()
        .filter((agreement) => recorders.forExchange(agreement.exchangeHash).sessionId === started.sessionId);
      expect(mine.length).toBeGreaterThan(0);

      const response = await post(pharma, `/internal/console/sessions/${started.sessionId}/stop`, {}, await operator());
      expect(response.status).toBe(200);
      const stopped = (await response.json()) as SessionStopped;

      expect(stopped).toMatchObject({ sessionId: started.sessionId, closed: { agreements: mine.length } });
      expect(stopped.receiptSpanId).toBeDefined();
      // Gone, which is what makes a message that arrives afterwards meet "no
      // agreement matching the message" and the peer re-handshake.
      expect(
        admitted.live().filter((agreement) => hexDigest(agreement.exchangeHash) === hexDigest(mine[0]?.exchangeHash)),
      ).toEqual([]);

      const spans = spansOf(pharma, started.sessionId);
      expect(spans).toContain(SPAN.sessionStopped);
      expect(spans.filter((name) => name === SPAN.sessionClosed)).toHaveLength(mine.length);
      expect(spans.filter((name) => name === SPAN.sessionStopped)).toHaveLength(1);
    });

    it('takes the session off the public status and dates the row', async () => {
      const status = await published<PublicNodeStatus>(pharma, '/public/status');
      expect(status.sessions?.find((entry) => entry.id === started.sessionId)?.stoppedAt).toBeDefined();

      const list = await get<SessionList>(pharma, '/internal/console/sessions', await viewer());
      const row = list.sessions.find((session) => session.id === started.sessionId);
      expect(Date.parse(row?.stoppedAt ?? '')).not.toBeNaN();

      // Still published: a stopped session happened, its receipts are signed, and a
      // reader handed its id has to be able to fetch it.
      const index = await published<{ sessions: string[] }>(pharma, '/.well-known/cohort-agent/receipts/');
      expect(index.sessions).toContain(started.sessionId);
    });

    it('writes one end to a session, whatever a second stop asks for', async () => {
      const response = await post(pharma, `/internal/console/sessions/${started.sessionId}/stop`, {}, await operator());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.not.toHaveProperty('receiptSpanId');
      expect(spansOf(pharma, started.sessionId).filter((name) => name === SPAN.sessionStopped)).toHaveLength(1);
    });

    /**
     * The claim a stop rests on: **after `session.stopped`, nothing new is admitted
     * under that session** (CTO review of SUP-1403).
     *
     * The Clinic here is doing exactly what a peer does after a stop closed its
     * agreement — it handshakes again, and its hello still names the session it was
     * answering. Admitting it would record an agreement, and then a crossing and a
     * result, under a session whose rail already has its one end; so the sponsor
     * refuses it and the Clinic gets a session of its own on the next attempt.
     *
     * The store is unchanged here because nothing of this session was in flight by
     * the time it was stopped — this run's arc had settled. What the case asserts
     * is the admission, not a gate on writing: a step already running finishes its
     * receipts where it was bound, which is the rule's own limit.
     */
    it('refuses a later hello that names the stopped session, and admits nothing under it', async () => {
      const before = spansOf(pharma, started.sessionId);

      const decision = await clinic.handshake.initiate({
        peerOrganization: 'pharma',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL, outputKind: 'range' },
        requesterSessionId: started.sessionId,
      });

      expect(decision.outcome).not.toBe('ADMITTED');
      // The sponsor's refusal names the session rather than the peer: nothing
      // about the Clinic's evidence is in question.
      expect(decision.reason).toContain('stopped by an operator');
      // And nothing was filed under the stopped session for it: no agreement, no
      // crossing, no outcome of this handshake.
      expect(spansOf(pharma, started.sessionId)).toEqual(before);
      // The refusal itself is filed under the deployment's own session, where
      // every refusal about a session this node will not open belongs.
      expect(spansOf(pharma, pharma.sessionId)).toContain(SPAN.handshakeOutcome);
    }, 60_000);

    /**
     * The other half of the same claim, on the side that started the session: a run
     * whose session was stopped asks nobody else — the boundary the stop closes,
     * not a gate on what a step already running may still write.
     *
     * Driven by calling the act with an id that is already stopped, which is the
     * loop's own check — it is made per peer, so a stop that lands while the act is
     * on laboratory two stops it before laboratory three. The alternative, racing a
     * real stop against a real act, would assert the same line and sometimes.
     */
    it('asks nobody else once the session it is running has been stopped', async () => {
      const before = spansOf(pharma, started.sessionId);

      const outcomes = await pharma.driver.openingAct({
        sessionId: started.sessionId,
        parameters: pharma.pharmaAgent.parameters,
      });

      expect(outcomes).toEqual([]);
      expect(spansOf(pharma, started.sessionId)).toEqual(before);
    }, 60_000);

    it('refuses to stop the session this deployment falls back to', async () => {
      const response = await post(pharma, `/internal/console/sessions/${pharma.sessionId}/stop`, {}, await operator());

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ status: 'bootstrap-session' });
      // Still open on the public status, because everything unbound still files
      // into it.
      const status = await published<PublicNodeStatus>(pharma, '/public/status');
      expect(status.sessions?.find((entry) => entry.id === pharma.sessionId)).not.toHaveProperty('stoppedAt');
    });

    it('refuses a stop against an id this node holds no store for', async () => {
      const response = await post(
        pharma,
        '/internal/console/sessions/s-01JQ4Z8KPVZZZZZZZZZZZZZZZZ/stop',
        {},
        await operator(),
      );

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({ status: 'unknown-session' });
    });
  });
});
