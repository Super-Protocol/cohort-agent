import type { AdmittedSession } from '@cohort-agent/egress';
import type { PeerVerifier } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { beforeEach, describe, expect, it } from 'vitest';

import type { BoundaryService } from '../boundary/boundary.service.js';
import { dataEnvelope, psiRoundMessage } from '../psi/psi-round.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import { EgressService } from './egress.service.js';

const LAB_A = 'lab-a.conf-apps.superprotocol.dev';
/** The session `COHORT_SESSION_ID` renders, which is what {@link RecordingRecorders} defaults to. */
const RENDERED = 's-spec';
/** One an operator started from the Sessions screen (ADR-010 §5.1). */
const STARTED = 's-01MB7MTBTHYY1HZ6ZMQ9MF9QMP';
const EXCHANGE_HASH = 'a'.repeat(64);
const COHORT_HANDLE = 'b'.repeat(32);
const POLICY_HASH = 'c'.repeat(64);

const session = (overrides: Partial<AdmittedSession> = {}): AdmittedSession => ({
  sessionId: STARTED,
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  peerSpiffeId: `spiffe://${LAB_A}/cohort-agent/lab/0123456789ab`,
  scope: {
    attributeClasses: ['lab-result'],
    outputKinds: ['range', 'psi-cardinality'],
    minSampleSize: 10,
    roundingWidth: 20,
    notAfter: '2099-01-01T00:00:00Z',
  },
  passportChain: ['a.passport.link'],
  policyHash: POLICY_HASH,
  ...overrides,
});

const round = (number: 1 | 2): unknown =>
  dataEnvelope(`psi-${number}-${COHORT_HANDLE}`, {
    ...psiRoundMessage({
      exchangeHash: EXCHANGE_HASH,
      cohortHandle: COHORT_HANDLE,
      round: number,
      payload: Buffer.from(`blinded-set-${number}`),
    }),
  });

/**
 * Which session an admitted message's payload is filed under (SUP-1437).
 *
 * The span and the bytes are one record of one crossing: `egress.message` names a
 * `message.hash` and `verify` step 7 re-hashes `messages/<hash>.json` **of the bundle that span is
 * in** against it. Before this, the span followed the session the caller threaded through and the
 * payload went to the store of the rendered `COHORT_SESSION_ID`, so a session an operator started
 * published spans citing files that were in another session's bundle — `INCOMPLETE — N required
 * parts missing`, one part per admitted message.
 *
 * Every case here therefore opens **two** sessions and admits on the second. The assertion that
 * matters is the one about the first: a suite that opens only the rendered session — which is
 * every suite this repository had — passes the defect by coincidence.
 */
describe('the session an admitted message is filed under', () => {
  let receipts: RecordingReceipts;
  let recorders: RecordingRecorders;
  let service: EgressService;
  let dispatched: number;

  beforeEach(async () => {
    receipts = new RecordingReceipts();
    recorders = new RecordingRecorders(receipts, new RecordingBundle().asService, new SessionProjection(), RENDERED);
    // The second store on this node, as `SessionRecordersService.open` opens one for a session the
    // console started (SUP-1420). The rendered one exists from the start, as it does in a process.
    await recorders.open(STARTED);
    dispatched = 0;

    const channel = {
      origin: `https://${LAB_A}`,
      fetch: async (): Promise<Response> => {
        dispatched += 1;
        return new Response(JSON.stringify({ accepted: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    };

    service = new EgressService(
      recorders.asRecorders,
      { channelFor: () => channel } as unknown as PeerVerifier,
      // The boundary in force, in the spelling an admitted session carries: the gateway refuses a
      // message whose session was admitted under another hash (`boundary-in-force`).
      { policyHash: POLICY_HASH } as unknown as BoundaryService,
    );
  });

  /** The `message.hash` of every crossing this service recorded, allowed or refused. */
  const recordedHashes = (): unknown[] =>
    receipts.named(SPAN.egressMessage).map((span) => span.attributes['message.hash']);

  it('answers a caller with the payload in the store the session’s own receipts are in', async () => {
    const sent = await service.answerCaller({
      receipts: recorders.forSession(STARTED),
      request: { schema: 'PsiRound', envelope: round(2), session: session() },
    });

    expect(sent.decision).toBe('allow');
    if (sent.decision !== 'allow') return;
    // The span cites this hash, so the bytes belong in the same bundle the span is written into.
    expect(recordedHashes()).toEqual([sent.messageHash]);
    expect(recorders.storeFor(STARTED).hashes).toEqual([sent.messageHash]);
    // And the rendered session's bundle is where the defect put them. Empty is the whole claim:
    // nothing of this session's crossing is in the store of a session that did not make it.
    expect(recorders.storeFor(RENDERED).messages.size).toBe(0);
  });

  it('sends to a peer with the payload in that same store, not the rendered one', async () => {
    const sent = await service.sendToPeer({
      hostname: LAB_A,
      receipts: recorders.forSession(STARTED),
      request: { schema: 'PsiRound', envelope: round(1), session: session() },
    });

    expect(sent.decision).toBe('allow');
    if (sent.decision !== 'allow') return;
    expect(dispatched).toBe(1);
    expect(recorders.storeFor(STARTED).hashes).toEqual([sent.messageHash]);
    expect(recorders.storeFor(RENDERED).messages.size).toBe(0);
  });

  /**
   * The compatibility half, and it is the reason the default stays: a deployment whose console
   * nobody touches threads no session through, and its payloads belong exactly where they always
   * went — the store of the session its spans are in, which there is the rendered one.
   */
  it('files under the rendered session when the caller threads none', async () => {
    const sent = await service.answerCaller({
      request: { schema: 'PsiRound', envelope: round(2), session: session({ sessionId: RENDERED }) },
    });

    expect(sent.decision).toBe('allow');
    if (sent.decision !== 'allow') return;
    expect(recorders.storeFor(RENDERED).hashes).toEqual([sent.messageHash]);
    expect(recorders.storeFor(STARTED).messages.size).toBe(0);
  });

  /**
   * A refused message is stored nowhere at all — it may hold exactly the content that was refused,
   * and the bundle is publishable by construction (ADR-006). The receipt for it is still the
   * session's, so the operator's own frame shows the refusal.
   */
  it('stores a refused message in no session’s bundle, and still files its receipt in this one', async () => {
    const sent = await service.answerCaller({
      receipts: recorders.forSession(STARTED),
      // The session was admitted under a hash the officer has since moved off: refused before
      // anything is normalised or hashed, which is why the receipt carries an empty `message.hash`.
      request: { schema: 'PsiRound', envelope: round(2), session: session({ policyHash: 'd'.repeat(64) }) },
    });

    expect(sent.decision).toBe('reject');
    if (sent.decision !== 'reject') return;
    expect(sent.rule).toBe('boundary-in-force');
    expect(recordedHashes()).toEqual(['']);
    expect(recorders.storeFor(STARTED).messages.size).toBe(0);
    expect(recorders.storeFor(RENDERED).messages.size).toBe(0);
  });
});
