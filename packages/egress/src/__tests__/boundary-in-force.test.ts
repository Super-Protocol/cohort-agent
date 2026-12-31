import { describe, expect, it } from 'vitest';
import { BOUNDARY_CHANGED } from '../gateway.js';
import { messageHash } from '../hash.js';
import { createEgressGateway, type EgressConfig, type EgressRequest, evaluateEgress } from '../index.js';
import { criteria, draftResult, envelope, NOW, POLICY_HASH, session, VOCABULARY } from './fixtures.js';

/**
 * The one rule that bounds a message against something decided **after** the
 * session opened (ADR-010 §4.2).
 *
 * Every other rule in this gateway holds a message to what the handshake admitted,
 * which is the right direction for everything the officer had already decided. The
 * operator console creates the exception: an officer who tightens the boundary
 * mid-session has decided something the agreement predates, and a run admitted
 * under the old meaning hash must not carry another message out under the new one.
 *
 * This is the **requester's** half of "apply closes agreements". The responder's
 * half is the agreement simply ceasing to exist, which stops the next handshake;
 * this is what stops the message already in flight, and it is here rather than in
 * the node because the node's own engine is not a thing the rules may read: they
 * are a deterministic function of the request and this config, so the caller reads
 * the hash in force and passes it.
 */
const config = (policyHashInForce?: string): EgressConfig => ({
  vocabulary: VOCABULARY,
  now: () => NOW,
  ...(policyHashInForce === undefined ? {} : { policyHashInForce }),
});

const request = (overrides: Partial<EgressRequest> = {}): EgressRequest => ({
  schema: 'CohortCriteria',
  envelope: envelope(criteria()),
  session: session(),
  ...overrides,
});

describe('the boundary in force', () => {
  it("lets a message through while the session's boundary is still the one in force", () => {
    expect(evaluateEgress(request(), config(POLICY_HASH)).decision).toBe('allow');
  });

  it('refuses a message on a session admitted under a boundary that has since moved', () => {
    const decision = evaluateEgress(request(), config('d'.repeat(64)));

    expect(decision.decision).toBe('reject');
    if (decision.decision !== 'reject') return;
    expect(decision.rule).toBe('boundary-in-force');
    expect(decision.reason).toBe(BOUNDARY_CHANGED);
    expect(decision.receipt).toMatchObject({
      'egress.decision': 'reject',
      'egress.rule': 'boundary-in-force',
      'egress.reason': BOUNDARY_CHANGED,
      // A refused message is not stored and did not cross, so it names no hash.
      'message.hash': '',
    });
  });

  it('says nothing about the content: the receipt names the boundary and not the message', () => {
    const decision = evaluateEgress(
      request({ schema: 'CohortResult', envelope: envelope(draftResult(47)) }),
      config('d'.repeat(64)),
    );

    expect(decision.decision).toBe('reject');
    if (decision.decision !== 'reject') return;
    // Refused before normalisation, so the count was neither rounded nor
    // suppressed nor hashed on the way to being refused: what happened is that the
    // officer moved the boundary.
    expect(decision.receipt['message.hash']).toBe('');
    expect(decision.receipt['egress.suppressed']).toBe(false);
    expect(JSON.stringify(decision.receipt)).not.toContain(messageHash(draftResult(47)));
  });

  it('is off where nothing applies a change, which is every node with no provider', () => {
    // Absent rather than defaulted: a node whose pack names no identity provider
    // cannot have had its boundary moved under a session, and a check against a
    // hash nobody passed would be a check against `undefined`.
    expect(evaluateEgress(request(), config()).decision).toBe('allow');
  });

  it('stops a send, not only an evaluation: the dispatch is never reached', async () => {
    let dispatched = 0;
    const gateway = createEgressGateway({
      dispatch: async () => {
        dispatched += 1;
        return {};
      },
      config: config('d'.repeat(64)),
    });

    const result = await gateway.send(request());

    expect(result.decision).toBe('reject');
    expect(dispatched).toBe(0);
  });
});
