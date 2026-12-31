import { createHash } from 'node:crypto';

import type { AdmittedSession } from '@cohort-agent/egress';
import { hexDigest } from '@cohort-agent/peer-attestation';
import type {
  AdmittedCaller,
  CohortResult,
  ExchangeRequest,
  HandshakeDecision,
  LabRequest,
} from '@cohort-agent/schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CohortDriverService } from '../agent/cohort-driver.service.js';
import type { PharmaAgentService } from '../agent/pharma-agent.service.js';
import type { SessionStateService } from '../agent/session-state.service.js';
import type { NodeConfig } from '../config/node-config.js';
import type { EgressService } from '../egress/egress.service.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import type { InboundHandshakeService } from '../handshake/inbound-handshake.service.js';
import type { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import type { NodeIdentityService } from '../identity/node-identity.service.js';
import type { IdentifierSetProvider } from '../psi/identifier-set.provider.js';
import type { PsiRunDecision, PsiRunGate } from '../psi/psi-run.gate.js';
import { PsiSessionService } from '../psi/psi-session.service.js';
import { SessionProjection } from '../session/session-projection.service.js';
import type { SessionViewService } from '../session/session-view.service.js';
import type { AppliedTrustService } from '../state/applied-trust.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import { InternalController } from './internal.controller.js';

const CLINIC = 'clinic.conf-apps.superprotocol.dev';
const LAB_B = 'lab-b.conf-apps.superprotocol.dev';
const SESSION_ID = 'session-lab-a-1';
const EXCHANGE_HASH = hexDigest(`sha256/${'x'.repeat(43)}`);
const POLICY_HASH = `sha256/${'p'.repeat(43)}`;
const ENTITIES_HASH = `sha256/${'e'.repeat(43)}`;
const COHORT_HANDLE = 'a'.repeat(32);

/**
 * Chains as a message writes them: three base64url segments, because unlike
 * `psi-session.service.spec.ts` every case here goes in through `/internal/a2a` and is therefore
 * held to `lab-request.schema.json` first.
 */
const ADMITTED_CHAIN = ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJsYWItYSJ9.c2lnbmF0dXJlLWxhYi1h'];
const ANOTHER_LABS_CHAIN = ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJsYWItYiJ9.c2lnbmF0dXJlLWxhYi1i'];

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

/** This laboratory's set, in the one shape the party accepts: lower-case sha-256 hex. */
const IDENTIFIERS = ['spid:a', 'spid:b', 'spid:c'].map((pseudonym) =>
  createHash('sha256').update(pseudonym).digest('hex'),
);

function callerWith(passportChain: readonly string[]): AdmittedCaller {
  return {
    hostname: CLINIC,
    spiffeId: `spiffe://${CLINIC}/cohort-agent/node/45ef61b52212`,
    passportChain: [...passportChain],
  } as unknown as AdmittedCaller;
}

function labRequest(overrides: Partial<LabRequest> = {}): LabRequest {
  return {
    messageType: 'LabRequest',
    exchangeHash: EXCHANGE_HASH,
    cohortHandle: COHORT_HANDLE,
    attributeClass: 'biomarker.x.presence',
    psi: {
      protocol: 'ecdh-psi-p256',
      dataStructure: 'raw',
      revealIntersection: false,
      outputKind: 'psi-cardinality',
    },
    passportChain: [...ADMITTED_CHAIN],
    ...overrides,
  };
}

function cohortResult(): CohortResult {
  return {
    messageType: 'CohortResult',
    exchangeHash: EXCHANGE_HASH,
    cohortHandle: COHORT_HANDLE,
    cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
    dropoutFactor: [],
    provenance: { policyHash: hexDigest(POLICY_HASH), receiptSpanIds: ['a'.repeat(16)] },
  } as unknown as CohortResult;
}

/** A message as the gate relays it: one DataPart and nothing else. */
function envelopeOf(payload: unknown): unknown {
  return {
    kind: 'message',
    messageId: 'under-test',
    role: 'agent',
    parts: [{ kind: 'data', data: payload }],
  };
}

/**
 * Which refusal reason crosses the boundary, for the refusals of a `LabRequest` and a
 * `CohortResult` (SUP-1409).
 *
 * The two reasons are two different facts about this node and the split between them is the
 * subject here. `not-admitted` is deliberately one answer for every way of not matching an
 * agreement — an exchange nobody admitted, a chain admitted for another laboratory, an attribute
 * class outside the admitted scope, a run this organization's own engine declined — because
 * separate texts would let any admitted organization probe which exchanges and cohorts are live
 * here. `not-accepted-by-this-role` is the one answer that is a statement about what this
 * organization *is*, and it is reached only after the message has been held to an agreement.
 *
 * Before this issue the `LabRequest` path had the split the other way round: everything that was
 * not a declined `RunPsi` was answered `not-accepted-by-this-role`, so a laboratory that refused a
 * message for a binding reason told the caller it was the wrong kind of organization.
 *
 * Real: the controller, the schema validator, `PsiSessionService` and the store the responder's
 * handshake writes. Standing in: the run gate's answer (`psi-run.gate.spec.ts` is its own suite)
 * and the collaborators no case here reaches.
 */
describe('the refusal reason a message is answered with', () => {
  let controller: InternalController;
  let psi: PsiSessionService;
  let admitted: AdmittedExchangeStore;
  let identifierSet: IdentifierSetProvider['set'];
  let runOutcome: 'ADMITTED' | 'DECLINED';
  let hasBrief: boolean;

  beforeEach(() => {
    admitted = new AdmittedExchangeStore();
    admitted.record({
      caller: callerWith(ADMITTED_CHAIN),
      request: REQUEST,
      decision: DECISION,
      boundary: { policyHash: POLICY_HASH, entitiesHash: ENTITIES_HASH },
    });

    identifierSet = {
      directory: '/dataset',
      size: IDENTIFIERS.length,
      identifiers: IDENTIFIERS,
    } as unknown as IdentifierSetProvider['set'];
    runOutcome = 'ADMITTED';
    hasBrief = false;

    const runGate = {
      admit: async ({ session }: { session: AdmittedSession }): Promise<PsiRunDecision> => {
        if (runOutcome === 'DECLINED') {
          return { outcome: 'DECLINED', reason: 'this organization permits no PSI run on this exchange' } as never;
        }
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

    psi = new PsiSessionService(
      /* The registry rather than one transport since ADR-010 §5.1: this service
         resolves the store by the exchange a round is on. The stand-in answers
         every session with one recorder, so what a case asserts on is the spans
         the service wrote, whichever session it filed them in. */
      new RecordingRecorders(new RecordingReceipts(), new RecordingBundle().asService, new SessionProjection())
        .asRecorders,
      {} as unknown as EgressService,
      admitted,
      {
        get set() {
          return identifierSet;
        },
      } as unknown as IdentifierSetProvider,
      runGate,
    );

    controller = new InternalController(
      { boundary: { datasetId: null } } as unknown as NodeConfig,
      {} as unknown as InboundHandshakeService,
      {} as unknown as OutboundHandshakeService,
      {} as unknown as NodeIdentityService,
      psi,
      admitted,
      {} as unknown as CohortDriverService,
      {
        get hasBrief() {
          return hasBrief;
        },
      } as unknown as PharmaAgentService,
      {} as unknown as SessionStateService,
      {} as unknown as SessionViewService,
      {} as unknown as AppliedTrustService,
    );
  });

  afterEach(() => {
    psi.onModuleDestroy();
  });

  const post = async (payload: unknown, session: { id?: string; callerHost?: string } = {}): Promise<unknown> =>
    await controller.a2a({
      session: { id: SESSION_ID, callerHost: CLINIC, ...session },
      body: envelopeOf(payload),
    });

  describe('a LabRequest refused for a binding reason', () => {
    /**
     * No agreement of this node matches the message, which is the plainest binding failure there
     * is — and the one `#onCriteria` and `#onResult` have always answered `not-admitted`.
     */
    it('is answered not-admitted when no agreement matches it', async () => {
      await expect(post(labRequest(), { callerHost: LAB_B })).resolves.toEqual({
        accepted: false,
        exchangeHash: EXCHANGE_HASH,
        reason: 'not-admitted',
      });
    });

    it('is answered not-admitted when the gate session is not the one the agreement binds', async () => {
      // The first message binds the agreement to a session; a second on another session of the
      // same caller is not a second way into it (`AdmittedExchangeStore.find`).
      await expect(post(labRequest())).resolves.toMatchObject({ accepted: true });
      await expect(post(labRequest(), { id: 'session-lab-a-2' })).resolves.toMatchObject({
        reason: 'not-admitted',
      });
    });

    /** SUP-1401: the chain the message declares is not the chain this node admitted. */
    it('is answered not-admitted when the declared passport chain is not the admitted one', async () => {
      await expect(post(labRequest({ passportChain: [...ANOTHER_LABS_CHAIN] }))).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });
    });

    it('is answered not-admitted when the attribute class is outside the admitted scope', async () => {
      await expect(post(labRequest({ attributeClass: 'dx.c50' }))).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });
    });

    /**
     * A DECLINED is this organization's own privacy decision rather than a mismatch, and it is
     * still answered with the same reason: nothing a caller may be told separates "no agreement of
     * mine covers this" from "mine declined it" (SUP-1274).
     */
    it('is answered not-admitted when this organization’s boundary declined the run', async () => {
      runOutcome = 'DECLINED';
      await expect(post(labRequest())).resolves.toMatchObject({ accepted: false, reason: 'not-admitted' });
    });
  });

  /**
   * The role statement, and the one message that still earns it: everything binding matched, and
   * the answer is that this organization holds notes rather than identifiers. A Clinic that
   * received a lab request is a misconfigured pack and not an attack, and by the time this is
   * answered the caller already holds the agreement it is about.
   */
  it('answers a LabRequest to an organization that holds no identifier set by role', async () => {
    identifierSet = null;
    await expect(post(labRequest())).resolves.toEqual({
      accepted: false,
      exchangeHash: EXCHANGE_HASH,
      reason: 'not-accepted-by-this-role',
    });
  });

  it('acknowledges a LabRequest this node can stand a responder up for', async () => {
    await expect(post(labRequest())).resolves.toEqual({
      accepted: true,
      exchangeHash: EXCHANGE_HASH,
      schema: 'LabRequest',
    });
  });

  /**
   * The same order on the other schema that can answer by role (SUP-1409): the binding first, so
   * that a caller with no agreement to show learns nothing about whether this organization holds a
   * study brief, and the role afterwards for the admitted peer that pushed a result at an
   * organization which asked nothing.
   */
  describe('a CohortResult at an organization that holds no study brief', () => {
    it('is answered not-admitted when no agreement matches it', async () => {
      await expect(post(cohortResult(), { callerHost: LAB_B })).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });
    });

    it('is answered by role when the caller does hold an admitted agreement', async () => {
      await expect(post(cohortResult())).resolves.toMatchObject({
        accepted: false,
        reason: 'not-accepted-by-this-role',
      });
    });
  });
});
