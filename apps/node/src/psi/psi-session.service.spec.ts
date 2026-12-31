import { createHash } from 'node:crypto';

import type { AdmittedSession } from '@cohort-agent/egress';
import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { AdmittedCaller, ExchangeRequest, HandshakeDecision, LabRequest } from '@cohort-agent/schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { EgressService } from '../egress/egress.service.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import type { IdentifierSetProvider } from './identifier-set.provider.js';
import type { PsiRunDecision, PsiRunGate } from './psi-run.gate.js';
import { PsiSessionError, PsiSessionService } from './psi-session.service.js';

const CLINIC = 'clinic.conf-apps.superprotocol.dev';
const LAB_A = 'lab-a.conf-apps.superprotocol.dev';
const SESSION_ID = 'session-lab-a-1';
const EXCHANGE_HASH = hexDigest(`sha256/${'x'.repeat(43)}`);
const POLICY_HASH = `sha256/${'p'.repeat(43)}`;
const ENTITIES_HASH = `sha256/${'e'.repeat(43)}`;

/**
 * The chain Lab A was presented with, and the one Lab B was. One proposal goes to every
 * laboratory of a pass, so both were presented under the same exchange hash — and the leaf of each
 * is addressed to the workload its own laboratory published, which is what makes them different
 * documents (SUP-1399).
 */
const ADMITTED_CHAIN = ['root.for.the.task', 'leaf.addressed.to.lab-a'];
const ANOTHER_LABS_CHAIN = ['root.for.the.task', 'leaf.addressed.to.lab-b'];

/** The exchange the Clinic put to this laboratory, as its own engine permitted it. */
const REQUEST = {
  subject: {
    type: 'agent',
    id: `spiffe://${CLINIC}/cohort-agent/node/45ef61b52212`,
    properties: { instance: 'i-01' },
  },
  action: { name: 'exchange' },
  resource: { type: 'dataset', id: 'lab-a-identifiers' },
  context: {
    outputKind: 'range',
    minSampleSize: 10,
    roundingWidth: 20,
    attributeClasses: ['biomarker.x.presence'],
    rawRecords: false,
    freeText: false,
    purpose: 'cohort-feasibility',
    passportDepth: 1,
    passportKMin: 10,
    passportKMax: 20,
  },
} as ExchangeRequest;

const DECISION: HandshakeDecision = {
  outcome: 'ADMITTED',
  stage: 'boundary.admitted',
  reason: 'the request is within this organization’s boundary',
  exchangeHash: `sha256/${'x'.repeat(43)}`,
  policyHash: POLICY_HASH,
};

/**
 * The facts the gate established about the caller, in the two fields this store reads: who it is,
 * and the chain it presented with its `HandshakeProve`. The whole envelope is
 * `inbound-handshake.service.spec.ts`'s subject; what is under test here is what the responder
 * does with a message afterwards.
 */
function callerWith(passportChain: readonly string[]): AdmittedCaller {
  return {
    hostname: CLINIC,
    spiffeId: `spiffe://${CLINIC}/cohort-agent/node/45ef61b52212`,
    passportChain: [...passportChain],
  } as unknown as AdmittedCaller;
}

function labRequest(passportChain: readonly string[]): LabRequest {
  return {
    messageType: 'LabRequest',
    exchangeHash: EXCHANGE_HASH,
    cohortHandle: 'cohort-01',
    attributeClass: 'biomarker.x.presence',
    psi: {
      protocol: 'ecdh-psi-p256',
      dataStructure: 'raw',
      revealIntersection: false,
      outputKind: 'psi-cardinality',
    },
    passportChain: [...passportChain],
  };
}

/** This laboratory's set, in the one shape the party accepts: lower-case sha-256 hex. */
const IDENTIFIERS = ['spid:a', 'spid:b', 'spid:c'].map((pseudonym) =>
  createHash('sha256').update(pseudonym).digest('hex'),
);

/**
 * A `LabRequest` against the chain its responder admitted (SUP-1401).
 *
 * The caller, the gate session and the exchange hash are all Lab A's own and all match — the
 * refusal under test is about the one field that names a credential. That is the shape the defect
 * had: a `LabRequest` carrying Lab B's passport reached Lab A, every binding check passed, and
 * nothing compared the chain.
 *
 * Real: the store the responder's handshake writes, and the party a prepare stands up. Standing in:
 * the run gate's answer (its own suite is `psi-run.gate.spec.ts`) and the egress gateway, which no
 * case here reaches.
 */
describe('the responder’s answer to a LabRequest', () => {
  let service: PsiSessionService;
  let receipts: RecordingReceipts;
  let admitted: AdmittedExchangeStore;
  /** Every session the run gate was asked to decide, so a case can read what it was built from. */
  let decided: AdmittedSession[];

  beforeEach(() => {
    receipts = new RecordingReceipts();
    admitted = new AdmittedExchangeStore();
    admitted.record({
      caller: callerWith(ADMITTED_CHAIN),
      request: REQUEST,
      decision: DECISION,
      boundary: { policyHash: POLICY_HASH, entitiesHash: ENTITIES_HASH },
    });
    decided = [];

    const runGate = {
      admit: async ({ session }: { session: AdmittedSession }): Promise<PsiRunDecision> => {
        decided.push(session);
        return {
          outcome: 'ADMITTED',
          session: {
            ...session,
            scope: { ...session.scope, outputKinds: [...session.scope.outputKinds, 'psi-cardinality'] },
          },
          policyHash: hexDigest(POLICY_HASH),
          evaluation: {} as never,
        };
      },
    } as unknown as PsiRunGate;

    const identifiers = {
      set: { directory: '/dataset', size: IDENTIFIERS.length, identifiers: IDENTIFIERS },
    } as unknown as IdentifierSetProvider;

    /* The registry rather than one transport since ADR-010 §5.1: this service
       resolves the store by the exchange a round is on. The stand-in answers every
       session with the `RecordingReceipts` above, so the assertions below are over
       the spans this service wrote, whichever session it filed them in. */
    service = new PsiSessionService(
      new RecordingRecorders(receipts, new RecordingBundle().asService, new SessionProjection()).asRecorders,
      {} as unknown as EgressService,
      admitted,
      identifiers,
      runGate,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  const answer = async (passportChain: readonly string[]) =>
    await service.answerLabRequest({
      sessionId: SESSION_ID,
      callerHost: CLINIC,
      labRequest: labRequest(passportChain),
    });

  /**
   * The admitted chain is the chain this exchange may be driven under, so the message that
   * declares it is answered with a prepared responder — and the session that responder holds
   * carries the chain the handshake admitted, not the one the message declared.
   */
  it('prepares a responder for the chain it admitted, and builds the session with that chain', async () => {
    const facts = await answer(ADMITTED_CHAIN);
    expect(facts.protocol).toBe('ecdh-psi-p256');

    // The session the run gate was asked about, which is also the session the party is prepared on
    // (`prepareResponder` is handed the gate's own copy of it). Its chain comes off the agreement,
    // which is what puts the responder's egress on the same footing as the requester's —
    // `request-basis` compares a `LabRequest` against `session.passportChain`, and before SUP-1401
    // the responder's session carried none at all.
    expect(decided).toHaveLength(1);
    expect(decided[0]?.passportChain).toEqual(ADMITTED_CHAIN);
    expect(decided[0]?.sessionId).toBe(SESSION_ID);

    // Nothing was refused, so the accepted chain writes no `passport.verify` of its own: the
    // handshake already wrote one for the chain it verified, and a second span per message would
    // say nothing the `psi.run` receipt does not.
    expect(receipts.named(SPAN.passportVerify)).toEqual([]);
  });

  /**
   * The defect itself. Same caller, same gate session, same exchange hash — every binding check
   * this node makes passes — and the chain is the one addressed to another laboratory's workload.
   */
  it('refuses a chain admitted for another laboratory, with a receipt, before its set is read', async () => {
    await expect(answer(ANOTHER_LABS_CHAIN)).rejects.toThrow(/passport chain is not the chain this node admitted/);

    // Before the run gate, therefore before this organization's whole identifier set is read into
    // a PSI party: a message that cannot be held to the agreement does not get that far.
    expect(decided).toEqual([]);

    const refusal = receipts.named(SPAN.passportVerify).at(-1);
    expect(refusal?.attributes['passport.reason']).toBe('passport.chain-not-admitted');
    expect(refusal?.attributes['passport.stage']).toBe('binding');
    expect(refusal?.attributes['narrowing.ok']).toBe(false);
    // Attributable: whose message it was, and which exchange it named.
    expect(refusal?.attributes['peer.hostname']).toBe(CLINIC);
    expect(refusal?.attributes['exchange.hash']).toBe(EXCHANGE_HASH);
    // A refused message is an outcome, not a step that failed (ADR-006).
    expect(refusal?.status).toBe('ok');
  });

  /**
   * The same refusal for every other way of differing, and it is the chain being compared rather
   * than its length: a prefix of the admitted chain is as unadmitted as another peer's leaf.
   */
  it('refuses a truncated chain and an extended one', async () => {
    await expect(answer([ADMITTED_CHAIN[0] ?? ''])).rejects.toThrow(PsiSessionError);
    await expect(answer([...ADMITTED_CHAIN, 'one.more.link'])).rejects.toThrow(PsiSessionError);
    await expect(answer([])).rejects.toThrow(PsiSessionError);
    expect(decided).toEqual([]);
    expect(receipts.named(SPAN.passportVerify)).toHaveLength(3);
  });

  /**
   * The chain is read before the scope, the order the handshake checks them in: until the chain is
   * the one this node admitted, what the message says about its attribute class is a claim the
   * caller made about itself (ADR-005 item 4).
   */
  it('refuses an unadmitted chain even where the rest of the message is within the admitted scope', async () => {
    const message = { ...labRequest(ANOTHER_LABS_CHAIN), attributeClass: 'dx.c50' };
    await expect(
      service.answerLabRequest({ sessionId: SESSION_ID, callerHost: CLINIC, labRequest: message }),
    ).rejects.toThrow(/passport chain/);

    expect(receipts.named(SPAN.passportVerify).at(-1)?.attributes['passport.reason']).toBe(
      'passport.chain-not-admitted',
    );
  });

  /**
   * Fail-closed where the caller is not the one the agreement names: the chain comparison is not
   * reached at all, because there is no agreement to compare against, and the answer is the one
   * sentence every binding failure gets.
   */
  it('still refuses a message from another caller before it reads any chain', async () => {
    await expect(
      service.answerLabRequest({ sessionId: SESSION_ID, callerHost: LAB_A, labRequest: labRequest(ADMITTED_CHAIN) }),
    ).rejects.toThrow(/no PSI session of this node matches this round/);

    expect(receipts.named(SPAN.passportVerify)).toEqual([]);
  });
});
