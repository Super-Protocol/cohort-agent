import { exchangeHash } from '@cohort-agent/boundary';
import { type PeerVerifier, svidOf } from '@cohort-agent/peer-attestation';
import type { ExchangeProposal, ExchangeRequest, HandshakeDecision, PassportChain } from '@cohort-agent/schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import type { BoundaryService } from '../boundary/boundary.service.js';
import type { NodeConfig } from '../config/node-config.js';
import type { NodeIdentityService } from '../identity/node-identity.service.js';
import type { PassportPlan, PassportService } from '../passport/passport.service.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import { OutboundHandshakeService } from './outbound-handshake.service.js';

const hostnameOf = (organization: string): string => `${organization}.conf-apps.superprotocol.dev`;

const LABORATORIES = ['lab-a', 'lab-b', 'lab-c'] as const;
const CLINIC = hostnameOf('clinic');

/** The stable id and the per-process instance a deployment publishes (ADR-005 item 1). */
const identityOf = (hostname: string) => ({
  spiffeId: `spiffe://${hostname}/cohort-agent/node/0123456789ab`,
  instance: 'i-01',
});

/** The one proposal a pass puts to every laboratory (`CohortDriverService.#laboratoryProposal`). */
const PROPOSAL: ExchangeProposal = {
  outputKind: 'range',
  minSampleSize: 10,
  roundingWidth: 20,
  attributeClasses: ['biomarker.x.presence'],
  rawRecords: false,
  freeText: false,
  purpose: 'cohort-feasibility',
};

/** The scope the requester's own officer signed, as `PassportService.plan` would answer it. */
const PLAN: PassportPlan = {
  taskId: '0123456789abcdef',
  depth: 0,
  scope: {
    attributeClasses: ['biomarker.x.presence'],
    outputKinds: ['range'],
    kMin: 10,
    kMax: 20,
    roundingWidthMin: 20,
    notAfter: '2026-12-31T12:15:00.000Z',
  },
};

/** One `HandshakeProve` as a peer's gate received it. */
interface Proven {
  readonly hostname: string;
  readonly passportChain: PassportChain;
  readonly exchangeRequest: ExchangeRequest;
}

/**
 * The requester's half of the handshake, against three laboratories that all admit.
 *
 * Everything peer-specific is real: the passport is addressed to the SVID of the workload that
 * was just attested, and each laboratory's gate records the `HandshakeProve` it was actually
 * sent — so a case can compare what this node holds for a peer against what that peer received,
 * rather than against the other half of the same lookup.
 *
 * What stands in is the surroundings: a channel that answers, an engine that permits, an issuer
 * that signs nothing. The committed policy sets and real tokens are the five-node suites' subject
 * (`three-peers.e2e.spec.ts`, `cohort-psi.e2e.spec.ts`); what is under test here is the
 * bookkeeping between a pass's handshakes and the message that follows it.
 */
describe('the requester-side handshake, over a pass of three laboratories', () => {
  let service: OutboundHandshakeService;
  let proven: Proven[];
  /** Every hello this service sent, which is where the session id travels. */
  let helloes: Record<string, unknown>[];
  let recorders: RecordingRecorders;

  beforeEach(() => {
    proven = [];
    helloes = [];

    const answer = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;

    const channelFor = (hostname: string) => ({
      origin: `https://${hostname}`,
      fetch: async (url: URL, init: { body: string }) => {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        if (url.pathname === '/a2a/handshake/hello') {
          helloes.push(body);
          return answer({
            outcome: 'CHALLENGED',
            challenge: { nonce: 'n'.repeat(32), calleeHost: hostname, expiresAt: '2026-12-31T12:15:00.000Z' },
          });
        }
        const request = body.exchangeRequest as ExchangeRequest;
        proven.push({ hostname, passportChain: body.passportChain as PassportChain, exchangeRequest: request });
        return answer({
          sessionId: `session-${hostname}`,
          decision: {
            outcome: 'ADMITTED',
            stage: 'boundary.admitted',
            reason: '',
            exchangeHash: await exchangeHash(request),
          } satisfies HandshakeDecision,
        });
      },
    });

    const config = {
      organization: 'clinic',
      hostname: CLINIC,
      instance: 'i-01',
      /* `COHORT_SESSION_ID`: the bootstrap session of this deployment, which the
         hello never announces (ADR-010 §5.1). The cases at the bottom of this
         file are about exactly that filter. */
      sessionId: 's-clinic',
      officer: { kid: 'officer-key-1' },
      // The peers of the trust in force, which is where every reader goes since
      // ADR-010 §4.4 put an applied generation behind that question.
      trust: { peers: LABORATORIES.map((organization) => ({ organization, hostname: hostnameOf(organization) })) },
    } as unknown as NodeConfig;

    const verifier = {
      verifyPeer: async (hostname: string) => ({
        outcome: 'VERIFIED' as const,
        peer: { identity: identityOf(hostname) },
      }),
      channelFor,
    } as unknown as PeerVerifier;

    const boundary = {
      engine: {
        policyHash: `sha256/${'p'.repeat(43)}`,
        entityStore: { entities: [] },
        evaluate: async () => ({ decision: 'permit' }),
      },
    } as unknown as BoundaryService;

    const identity = {
      spiffeId: identityOf(CLINIC).spiffeId,
      identityKid: 'identity-key-1',
      signProof: async () => 'aaa.bbb.ccc',
    } as unknown as NodeIdentityService;

    // One link per peer, named by the audience it was issued for: a passport is addressed to the
    // workload this node just attested, so two laboratories never hold the same one.
    const passports = {
      plan: () => PLAN,
      present: async (args: { audience: string }) => ({ chain: [`passport.for.${args.audience}`], claims: {} }),
    } as unknown as PassportService;

    recorders = new RecordingRecorders(
      new RecordingReceipts(),
      new RecordingBundle().asService,
      new SessionProjection(),
      's-clinic',
    );
    service = new OutboundHandshakeService(config, verifier, boundary, identity, passports, recorders.asRecorders);
  });

  /** The pass the driver makes: the same proposal to every laboratory the pack names, in order. */
  const pass = async (): Promise<HandshakeDecision[]> => {
    const decisions: HandshakeDecision[] = [];
    for (const organization of LABORATORIES) {
      decisions.push(
        await service.initiate({ peerOrganization: organization, datasetId: 'clinic-records', proposal: PROPOSAL }),
      );
    }
    return decisions;
  };

  /**
   * SUP-1399. The proposal is one document for all three, so the exchange hash is one value for
   * all three: keyed on it alone, each handshake of the pass overwrote the one before it and every
   * peer's lookup answered with the last laboratory's passport — a credential issued to somebody
   * else, carried on the `LabRequest` to a laboratory that never agreed to it.
   */
  it('holds the chain it presented to each laboratory, and answers each lookup with that one', async () => {
    const decisions = await pass();
    expect(decisions.map((decision) => decision.outcome)).toEqual(['ADMITTED', 'ADMITTED', 'ADMITTED']);

    // Three boundaries answering one question, which is why the hash cannot be the whole key.
    const hashes = new Set(decisions.map((decision) => decision.exchangeHash));
    expect(hashes.size).toBe(1);
    const [hash] = hashes;

    for (const organization of LABORATORIES) {
      const hostname = hostnameOf(organization);
      expect(service.presentedChain(hash ?? '', hostname)).toEqual([`passport.for.${svidOf(identityOf(hostname))}`]);
    }

    // And each of those is the chain that laboratory was actually sent, read off its own
    // `HandshakeProve` rather than off the other end of the same lookup.
    expect(proven).toHaveLength(3);
    for (const sent of proven) {
      expect(service.presentedChain(hash ?? '', sent.hostname)).toEqual(sent.passportChain);
    }
    // The three are genuinely different documents, so answering one for another is observable.
    expect(new Set(proven.map((sent) => sent.passportChain.join(','))).size).toBe(3);
  });

  /**
   * The same key, for the document a PSI run is decided over: `PsiRunGate` asks the requester for
   * the exchange request it presented, and a run against the wrong peer's document would be a
   * decision taken over an agreement another laboratory made.
   */
  it('holds the request it presented to each laboratory', async () => {
    const [first] = await pass();
    const hash = first?.exchangeHash ?? '';

    for (const sent of proven) {
      expect(service.presentedRequest(hash, sent.hostname)).toEqual(sent.exchangeRequest);
    }
  });

  /**
   * Fail-closed in the other direction: a peer this node never put the exchange to is answered
   * with nothing, so a `LabRequest` to it is unsendable rather than sendable with a chain it
   * never agreed to.
   */
  it('answers nothing for a peer the exchange was not put to', async () => {
    const [first] = await pass();
    const hash = first?.exchangeHash ?? '';

    expect(service.presentedChain(hash, hostnameOf('lab-d'))).toBeUndefined();
    expect(service.presentedRequest(hash, hostnameOf('lab-d'))).toBeUndefined();
    expect(service.presentedChain(hash, '')).toBeUndefined();
  });

  /**
   * The hash is asked for in two framings — `sha256/<base64url>` on a decision, 64 hex on an A2A
   * session (`admitted-session.ts`) — and the peer is asked for by hostname, which is also the
   * SPIFFE trust domain. Both callers have to find the same entry.
   */
  it('is found under either spelling of the exchange hash', async () => {
    const [first] = await pass();
    const hash = first?.exchangeHash ?? '';
    const hex = Buffer.from(hash.slice('sha256/'.length), 'base64url').toString('hex');

    const hostname = hostnameOf('lab-a');
    expect(service.presentedChain(hex, hostname)).toEqual(service.presentedChain(hash, hostname));
    expect(service.presentedChain(hex, hostname)).toBeDefined();
  });

  /**
   * The session a leg announces, and the store its exchange is filed in
   * (ADR-010 §5.1).
   *
   * These two cases are the contract the driver's **mid-arc** legs rest on. The
   * Clinic delegating to a laboratory, and the result travelling back to the
   * sponsor, each pass `forExchange(inbound).sessionId` unconditionally — the
   * session they are answering, whatever it is — and it is this service that
   * decides what reaches the wire: a session this node is running is announced, and
   * the bootstrap session is not, because `COHORT_SESSION_ID` is a chart value like
   * `s-clinic` rather than an id a responder would file under. Deciding it here
   * rather than at each leg is what keeps the two legs one line each.
   */
  describe('the session a leg announces', () => {
    it('is the one it is running, and the exchange is filed under it', async () => {
      const session = `s-${'01JQ4Z8KPV'.padEnd(26, 'Z')}`;

      const decision = await service.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: PROPOSAL,
        requesterSessionId: session,
      });

      expect(decision.outcome).toBe('ADMITTED');
      expect(helloes.at(0)).toMatchObject({ requesterSessionId: session });
      // And the interior of this arc files where the handshake did: the criteria
      // that follow resolve the store by this hash.
      expect(recorders.bound.get(decision.exchangeHash)).toBe(session);
      expect(recorders.opened).toEqual([session]);
    });

    it("is nothing at all when it is the deployment's own bootstrap session", async () => {
      const decision = await service.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: PROPOSAL,
        // What `forExchange` answers for an arc nobody named a session for — every
        // `0.1.8` caller and the bootstrap act.
        requesterSessionId: 's-clinic',
      });

      expect(decision.outcome).toBe('ADMITTED');
      expect(helloes.at(0)).not.toHaveProperty('requesterSessionId');
      // No store was opened for it either: the bootstrap session is the one the
      // module already built.
      expect(recorders.opened).toEqual(['s-clinic']);
    });
  });
});
