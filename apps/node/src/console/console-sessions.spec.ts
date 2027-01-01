import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPolicies, sha256OfJson } from '@cohort-agent/boundary';
import type { TrustStore } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { organizationPackSchema, type SessionParameters, sessionIdSchema } from '@cohort-agent/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clinicConfig } from '../agent/__tests__/clinic-config.js';
import { PHARMA_BRIEF, repoRoot } from '../agent/__tests__/local-records.js';
import type { CohortDriverService } from '../agent/cohort-driver.service.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import type { ConsoleActor } from '../auth/console-actor.js';
import type { BoundaryService } from '../boundary/boundary.service.js';
import type { NodeConfig } from '../config/node-config.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { SessionProjection } from '../session/session-projection.service.js';
import type { OrganizationStateService } from '../state/organization-state.service.js';
import type { SigningKeyService } from '../state/signing-key.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import {
  ConsoleSessionsService,
  NoSuchSession,
  SessionNotStoppable,
  UncheckableParameter,
} from './console-sessions.service.js';

/**
 * Sessions as signed state, on the node that starts them (ADR-010 §5.1).
 *
 * Over the committed Pharma brief and the committed Pharma policy set, because
 * both are what the deployment runs: the parameters a start defaults to are the
 * brief's, and what makes an output kind uncheckable is a permit policy of the set
 * in force not naming it. A fixture for either would be this suite asserting
 * against itself.
 *
 * The store, the signing key and the driver are stand-ins — opening a real store
 * means a signing recorder and a directory per session, and the end-to-end suite
 * does that over real ones. What is real here is every decision: which parameters
 * are refused and on which field, what the document carries, what the receipt
 * carries, and what a stop closes.
 */
describe('a session started from the console', () => {
  const PHARMA_POLICIES = readPolicies(join(repoRoot, 'policies', 'pharma'));
  const POLICY_HASH = `sha256/${'P'.repeat(43)}`;
  const ENTITIES_HASH = `sha256/${'E'.repeat(43)}`;

  const actor: ConsoleActor = {
    subject: 'operator-1',
    subjectHash: `sha256/${'S'.repeat(43)}`,
    role: 'operator',
    expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    issuer: 'https://idp.test/realms/pharma',
    tokenHash: `sha256/${'T'.repeat(43)}`,
  };

  let receipts: RecordingReceipts;
  let bundle: RecordingBundle;
  let recorders: RecordingRecorders;
  let admitted: AdmittedExchangeStore;
  let startOpeningAct: ReturnType<typeof vi.fn>;
  let acting: boolean;
  let durable: boolean;

  /**
   * Pharma's committed configuration: its own pack's peers and its own brief.
   *
   * `clinicConfig` is the committed-configuration helper every unit suite of this
   * repository builds on; what differs for the sponsor is the pack it reads its
   * peers out of and the brief it holds, and both are read from `policies/pharma`
   * rather than named here.
   */
  const PHARMA_PACK = organizationPackSchema.parse(
    JSON.parse(readFileSync(join(repoRoot, 'policies', 'pharma', 'pack.json'), 'utf8')),
  );

  const config = (overrides: Partial<NodeConfig> = {}): NodeConfig =>
    clinicConfig({
      organization: PHARMA_PACK.organization,
      // The peers in force, which since SUP-1381 the node reads off the live trust
      // store rather than off its configuration: an officer may add one through
      // the console, and a session's parameters are checked against what is
      // approved now.
      trust: { peers: PHARMA_PACK.trust.peers } as unknown as TrustStore,
      officer: PHARMA_PACK.officer,
      packDocument: PHARMA_PACK,
      sessionId: 's-spec',
      studyBriefFile: PHARMA_BRIEF,
      ...overrides,
    });

  /** The set in force, as the service reads it: the permits and the classes. */
  const boundary = (policies = PHARMA_POLICIES): BoundaryService =>
    ({
      attributeClasses: ['dx.c50', 'age.band', 'biomarker.x.presence'],
      engine: { policySet: { hash: POLICY_HASH, policies } },
    }) as unknown as BoundaryService;

  const serviceOver = (options: { boundary?: BoundaryService; brief?: boolean } = {}): ConsoleSessionsService =>
    new ConsoleSessionsService(
      config(),
      options.boundary ?? boundary(),
      new PharmaAgentService(config(options.brief === false ? { studyBriefFile: null } : {})),
      {
        get acting() {
          return acting;
        },
        startOpeningAct,
      } as unknown as CohortDriverService,
      recorders.asRecorders,
      {
        ensure: async () => {},
        get durable() {
          return durable;
        },
        key: { kid: 'signing-kid-1' },
        sign: async () => 'the-signature',
      } as unknown as SigningKeyService,
      { inForce: { generation: 0 } } as unknown as OrganizationStateService,
      admitted,
    );

  beforeEach(() => {
    receipts = new RecordingReceipts();
    bundle = new RecordingBundle();
    recorders = new RecordingRecorders(receipts, bundle.asService, new SessionProjection(), 's-spec');
    admitted = new AdmittedExchangeStore();
    startOpeningAct = vi.fn();
    acting = false;
    durable = true;
  });

  /** The brief's own parameters, which a start that names none runs with. */
  const briefParameters = (): SessionParameters => new PharmaAgentService(config()).parameters;

  describe('the start itself', () => {
    it('mints an id of the shape every responder validates, and opens a store for it', async () => {
      const started = await serviceOver().start({ actor });

      expect(started.accepted).toBe(true);
      expect(sessionIdSchema.safeParse(started.sessionId).success).toBe(true);
      expect(started.sessionId).not.toBe('s-spec');
      // Opened before anything was written into it, which is what makes the
      // receipt below a receipt of a session that exists.
      expect(recorders.opened).toEqual([started.sessionId]);
    });

    it('runs the act with the parameters, not with the brief verbatim', async () => {
      const parameters: SessionParameters = {
        ...briefParameters(),
        attributeClasses: ['dx.c50'],
        criteria: [{ id: 'dx.primary', op: 'eq', value: 'c50' }],
      };
      const started = await serviceOver().start({ parameters, actor });

      expect(startOpeningAct).toHaveBeenCalledWith({ sessionId: started.sessionId, parameters });
    });

    it('defaults to the signed brief’s own parameters, and says so by their hash', async () => {
      const started = await serviceOver().start({ actor });

      expect(started.parametersHash).toBe(await sha256OfJson(briefParameters() as never));
      expect(startOpeningAct).toHaveBeenCalledWith({
        sessionId: started.sessionId,
        parameters: briefParameters(),
      });
    });

    it('signs sessions/<id>.json before the receipt that names its hash', async () => {
      const started = await serviceOver().start({ actor });

      expect(bundle.kinds('session')).toEqual([{ kind: 'session', subject: started.sessionId }]);
      // The order is the apply path's: the document is written, then the receipt.
      // A receipt naming a hash of parameters nobody can read would be worse than
      // no receipt at all.
      expect(bundle.artifacts.at(-1)?.kind).toBe('session');
      expect(receipts.spans.map((span) => span.name)).toEqual([SPAN.sessionStarted]);
    });

    it('records the parameters’ hash, the boundary in force and the operator’s subject hash', async () => {
      const started = await serviceOver().start({ actor });
      const span = receipts.spans.at(0);

      expect(span?.attributes).toMatchObject({
        'session.id': started.sessionId,
        'session.parameters_hash': started.parametersHash,
        'policy.hash': POLICY_HASH,
        'change.generation': 0,
        'actor.role': 'operator',
        'actor.subject_hash': actor.subjectHash,
        'idp.issuer': actor.issuer,
      });
      // Published, so nothing a person is identified by (§2.3).
      expect(JSON.stringify(span?.attributes)).not.toContain('operator-1');
    });

    it('starts a session on a node with no signing key, and writes no document for it', async () => {
      durable = false;
      const started = await serviceOver().start({ actor });

      // The read-only product of §7.4: this deployment applies nothing and holds
      // no key, so an unsigned file where a reader checks a signature would be a
      // claim with nothing behind it. The session still runs.
      expect(started.accepted).toBe(true);
      expect(bundle.kinds('session')).toEqual([]);
      expect(receipts.spans.map((span) => span.name)).toEqual([SPAN.sessionStarted]);
    });

    it('answers a node with no brief with the reason, and mints nothing', async () => {
      const started = await serviceOver({ brief: false }).start({ actor });

      expect(started).toMatchObject({ accepted: false, reason: 'no-study-brief', sessionId: 's-spec' });
      expect(recorders.opened).toEqual([]);
    });

    it('refuses a second act over a running one, and mints nothing', async () => {
      acting = true;
      const started = await serviceOver().start({ actor });

      // Not a second session: driving the same brief against the same
      // laboratories twice is not what a second start means, and the id answered
      // with is the bootstrap one because nothing was minted.
      expect(started).toMatchObject({ accepted: false, reason: 'already-running', sessionId: 's-spec' });
      expect(started.asking).toEqual(['Clinic']);
      expect(recorders.opened).toEqual([]);
      expect(startOpeningAct).not.toHaveBeenCalled();
    });
  });

  /**
   * What the signed set makes uncheckable is a 422 naming the field, and nothing
   * is minted: a session that could not possibly be admitted must not handshake
   * three laboratories before saying so.
   */
  /**
   * What the console builds a start out of (SUP-1420).
   *
   * Every assertion here is paired with the refusal beside it in the suite
   * below: the template is only worth serving if an option it offers is an option
   * `#check` admits, and a catalogue that drifted from the checker would draw a
   * form whose submit is a 422. So each field is asserted against the same
   * committed document the refusal is asserted against.
   */
  describe('the template a start is built from', () => {
    it('opens on the signed brief’s own parameters and the floor it states', () => {
      const template = serviceOver().template(new Date('2027-01-01T09:00:00.000Z'));

      expect(template.observedAt).toBe('2027-01-01T09:00:00.000Z');
      expect(template.parameters).toEqual(briefParameters());
      // The floor is the brief's and is not a parameter: it is served so the form
      // can state it, never so it can offer a field for it.
      expect(template.minSampleSize).toBe(10);
      expect(template.passportScope).toEqual({
        kMin: config().boundary.passportScope.kMin,
        kMax: config().boundary.passportScope.kMax,
      });
    });

    it('offers the classes the signed entity set declares and nothing else', () => {
      expect(serviceOver().template().attributeClasses).toEqual(['dx.c50', 'age.band', 'biomarker.x.presence']);
    });

    it('offers only the output kinds a permit policy of the set in force names', async () => {
      const without = boundary(PHARMA_POLICIES.filter((policy) => policy.id !== 'clinic-psi-run'));

      expect(serviceOver().template().outputKinds).toContain('psi-cardinality');
      expect(serviceOver({ boundary: without }).template().outputKinds).not.toContain('psi-cardinality');
      // And the kind it stopped offering is the kind a start is now refused on,
      // which is the only reason the catalogue is worth serving.
      await expect(
        serviceOver({ boundary: without }).start({
          parameters: { ...briefParameters(), outputKind: 'psi-cardinality' },
          actor,
        }),
      ).rejects.toMatchObject({ field: 'parameters.outputKind' });
    });

    it('offers the peers the pack approves, by the token a parameter names them with', () => {
      expect(serviceOver().template().peers).toEqual(
        PHARMA_PACK.trust.peers.map((peer) => ({ organization: peer.organization, displayName: peer.displayName })),
      );
    });

    it('offers the published vocabulary’s criteria, each with its closed domain', () => {
      expect(serviceOver().template().criteria).toEqual([
        { id: 'dx.primary', values: ['c50', 'c34', 'c18', 'c61'] },
        { id: 'age.band', values: ['35-44', '45-54', '55-64', '65-74'] },
        { id: 'therapy.line', values: ['first', 'second', 'third'] },
      ]);
    });

    it('carries no parameters and no floor on a deployment with no brief', () => {
      const template = serviceOver({ brief: false }).template();

      // A laboratory answers a start with `no-study-brief`, so a form on it would
      // be a form with nothing to ask — and an absent field is what says so.
      expect(template.parameters).toBeUndefined();
      expect(template.minSampleSize).toBeUndefined();
      expect(template.attributeClasses).not.toHaveLength(0);
    });
  });

  describe('a parameter the signed set makes uncheckable', () => {
    const start = async (parameters: Partial<SessionParameters>, boundaryOverride?: BoundaryService) =>
      await serviceOver({ ...(boundaryOverride === undefined ? {} : { boundary: boundaryOverride }) }).start({
        parameters: { ...briefParameters(), ...parameters },
        actor,
      });

    it('refuses a peer the pack does not approve', async () => {
      await expect(start({ peerOrganizations: ['lab-z'] })).rejects.toMatchObject({
        name: 'UncheckableParameter',
        field: 'parameters.peerOrganizations',
      });
      expect(recorders.opened).toEqual([]);
    });

    it('refuses an attribute class the signed entity set does not declare', async () => {
      await expect(start({ attributeClasses: ['genome.sequence'] })).rejects.toBeInstanceOf(UncheckableParameter);
      await expect(start({ attributeClasses: ['genome.sequence'] })).rejects.toMatchObject({
        field: 'parameters.attributeClasses',
      });
    });

    it('refuses an output kind no permit policy of the set in force names', async () => {
      // The committed set permits `psi-cardinality` on `RunPsi` alone, so a set
      // without that policy is a boundary that permits it for nobody — which is
      // the real shape of this refusal rather than an invented kind.
      const without = boundary(PHARMA_POLICIES.filter((policy) => policy.id !== 'clinic-psi-run'));

      await expect(start({ outputKind: 'psi-cardinality' }, without)).rejects.toMatchObject({
        field: 'parameters.outputKind',
      });
      // And the same kind against the set as the officer signed it is fine.
      await expect(start({ outputKind: 'psi-cardinality' })).resolves.toMatchObject({ accepted: true });
    });

    it('refuses a criterion the published vocabulary does not name', async () => {
      await expect(start({ criteria: [{ id: 'patient.name', op: 'eq', value: 'x' }] })).rejects.toMatchObject({
        field: 'parameters.criteria',
      });
    });
  });

  describe('stopping a session', () => {
    const agreementOn = (exchangeHash: string, callerHost: string) =>
      admitted.record({
        caller: {
          hostname: callerHost,
          spiffeId: `spiffe://${callerHost}/cohort-agent/node/abcdef123456`,
          // The chain this exchange was admitted under, which the agreement keeps
          // since SUP-1401 so a later `LabRequest` is held to it.
          passportChain: ['aaa.bbb.ccc'],
        } as never,
        request: {
          context: {
            outputKind: 'range',
            minSampleSize: 10,
            roundingWidth: 20,
            attributeClasses: ['dx.c50'],
            rawRecords: false,
            freeText: false,
            purpose: 'cohort-feasibility',
          },
        } as never,
        decision: { outcome: 'ADMITTED', exchangeHash } as never,
        boundary: { policyHash: POLICY_HASH, entitiesHash: ENTITIES_HASH },
      });

    it('closes the agreements of that session, each as a receipt, and nobody else’s', async () => {
      const service = serviceOver();
      const started = await service.start({ actor });
      const mine = 'a'.repeat(64);
      const other = 'b'.repeat(64);
      agreementOn(mine, 'clinic.test');
      agreementOn(other, 'lab-a.test');
      recorders.bindExchange(mine, started.sessionId);
      recorders.bindExchange(other, 's-spec');

      const stopped = await service.stop(started.sessionId, { actor });

      expect(stopped.closed.agreements).toBe(1);
      expect(admitted.live().map((agreement) => agreement.exchangeHash)).toEqual([other]);
      expect(receipts.spans.map((span) => span.name)).toEqual([
        SPAN.sessionStarted,
        SPAN.sessionClosed,
        SPAN.sessionStopped,
      ]);
      expect(receipts.spans.at(1)?.attributes).toMatchObject({
        reason: 'operator.stopped',
        'exchange.hash': mine,
        'peer.hostname': 'clinic.test',
      });
      expect(receipts.spans.at(2)?.attributes).toMatchObject({
        'session.id': started.sessionId,
        'session.closed_agreements': 1,
        'actor.subject_hash': actor.subjectHash,
      });
    });

    it('writes one end to a session, whatever a second stop asks for', async () => {
      const service = serviceOver();
      const started = await service.start({ actor });
      await service.stop(started.sessionId, { actor });

      const again = await service.stop(started.sessionId, { actor });

      expect(again).toMatchObject({ sessionId: started.sessionId, closed: { agreements: 0 } });
      expect(again).not.toHaveProperty('receiptSpanId');
      expect(receipts.spans.filter((span) => span.name === SPAN.sessionStopped)).toHaveLength(1);
    });

    it('refuses an id this node holds no store for', async () => {
      await expect(serviceOver().stop('s-01JQ4Z8KPVZZZZZZZZZZZZZZZZ')).rejects.toBeInstanceOf(NoSuchSession);
    });

    /**
     * The session this deployment falls back to cannot end. Everything unbound
     * keeps filing into it — the bootstrap act, a `0.1.8` caller's exchange, the
     * refusal of an envelope this node could not read — so a stop would close those
     * agreements, publish it as stopped and then go on writing into it.
     */
    it('refuses to stop the session this deployment falls back to', async () => {
      const service = serviceOver();

      await expect(service.stop('s-spec')).rejects.toBeInstanceOf(SessionNotStoppable);
      // Nothing was closed and nothing was written: the refusal is before the
      // first of either.
      expect(receipts.spans).toEqual([]);
      expect(recorders.stopped('s-spec')).toBe(false);
    });
  });

  /**
   * One act at a time, across the window the minting opens (CTO review of
   * SUP-1403).
   *
   * `driver.acting` is only true once the act is running, and a start awaits the
   * store, the parameters' hash and the signature before it gets there. Two
   * operators in that window — or one double-click — would each mint an id, each
   * sign a document and each start an act, with one flag for two of them.
   */
  describe('two starts in one window', () => {
    it('mints once and answers the second with already-running', async () => {
      const service = serviceOver();

      const [first, second] = await Promise.all([service.start({ actor }), service.start({ actor })]);

      const accepted = [first, second].filter((answer) => answer.accepted);
      const refused = [first, second].filter((answer) => !answer.accepted);
      expect(accepted).toHaveLength(1);
      expect(refused.at(0)).toMatchObject({ reason: 'already-running', sessionId: 's-spec' });
      // One id minted, one document signed, one act started.
      expect(recorders.opened).toEqual([accepted.at(0)?.sessionId]);
      expect(bundle.kinds('session')).toHaveLength(1);
      expect(startOpeningAct).toHaveBeenCalledTimes(1);
    });

    it('releases the reservation when a start refuses, so the next one is not blocked', async () => {
      const service = serviceOver();

      await expect(
        service.start({ parameters: { ...briefParameters(), peerOrganizations: ['lab-z'] }, actor }),
      ).rejects.toBeInstanceOf(UncheckableParameter);

      // A reservation that outlived the 422 would be a console answering
      // `already-running` for the rest of the process's life.
      await expect(service.start({ actor })).resolves.toMatchObject({ accepted: true });
    });
  });
});
