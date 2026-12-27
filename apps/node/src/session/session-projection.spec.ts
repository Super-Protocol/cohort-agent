import { describe, expect, it } from 'vitest';

import type { NodeReceiptSpan } from '../receipts/receipts.port.js';
import { SessionProjection } from './session-projection.service.js';

/**
 * The projection reads receipts and nothing else.
 *
 * Every case here is the same assertion from a different side: a field is filled
 * by the span that carries it, and by no other route. A step that did not happen
 * leaves its field absent, which is what lets the dashboard render the absence
 * instead of a plausible value (ADR-009 item 4).
 */
describe('the session projection', () => {
  const at = new Date('2026-12-27T14:02:41.000Z');
  const later = new Date('2026-12-27T14:03:10.000Z');

  const observe = (projection: SessionProjection, span: NodeReceiptSpan, when = at, spanId = 'aaaaaaaaaaaaaaaa') =>
    projection.observe(span, spanId, when);

  it('knows nothing before the first receipt', () => {
    const projection = new SessionProjection();

    expect(projection.startedAt).toBeNull();
    expect(projection.policy).toBeNull();
    expect(projection.peers).toEqual([]);
    expect(projection.outcomes).toEqual([]);
    expect(projection.crossings).toEqual([]);
    expect(projection.psi).toBeNull();
    expect(projection.agentConclusion).toBeNull();
    expect(projection.modelCalls).toBe(0);
    expect(projection.inside.size).toBe(0);
  });

  it('starts the session at the first span it sees, whatever that span is', () => {
    const projection = new SessionProjection();

    observe(projection, { name: 'policy.loaded', attributes: { 'policy.hash': 'sha256/x' } });
    observe(projection, { name: 'policy.loaded', attributes: { 'policy.hash': 'sha256/y' } }, later);

    expect(projection.startedAt).toEqual(at);
  });

  it('reads the boundary from `policy.loaded`', () => {
    const projection = new SessionProjection();

    observe(projection, {
      name: 'policy.loaded',
      attributes: {
        'policy.hash': `sha256/${'A'.repeat(43)}`,
        'policy.version': '0.1.0',
        'policy.signer_kid': 'officer',
        'policy.cedar_lang_version': '4.7',
      },
    });

    expect(projection.policy).toEqual({
      hash: `sha256/${'A'.repeat(43)}`,
      version: '0.1.0',
      signerKid: 'officer',
      cedarLangVersion: '4.7',
    });
  });

  describe('peers', () => {
    const peer = 'lab-a.conf-apps.superprotocol.dev';

    it('records a peer from the spans of a verification', () => {
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.peer.tls',
        attributes: { 'peer.hostname': peer, 'peer.tls_fingerprint': `sha256/${'B'.repeat(43)}` },
      });
      observe(projection, {
        name: 'handshake.peer.evidence',
        attributes: {
          'peer.hostname': peer,
          'peer.bundle_issued_at': at.toISOString(),
          'peer.signer_binding': 'x509/tdx-azure/hardware-bound',
        },
      });
      observe(projection, {
        name: 'handshake.peer.digest',
        attributes: {
          'peer.hostname': peer,
          'peer.observed_digest': 'a'.repeat(64),
          'peer.expected_digests': ['a'.repeat(64)],
          decision: 'approved',
        },
      });

      expect(projection.peers).toEqual([
        expect.objectContaining({
          hostname: peer,
          evidenceFetched: true,
          chainVerified: true,
          evidenceFresh: true,
          signerHardwareBound: true,
          digestApproved: true,
          observedDigest: 'a'.repeat(64),
        }),
      ]);
    });

    it('reads a signer that is not hardware-bound as exactly that', () => {
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.peer.evidence',
        attributes: { 'peer.hostname': peer, 'peer.signer_binding': 'x509/none/not-hardware-bound' },
      });

      expect(projection.peers[0]?.signerHardwareBound).toBe(false);
    });

    it('does not invent a peer from a boundary decision about one', () => {
      // A responder decides a request from a caller its *gate* attested; the node
      // itself verified nobody, and a "verdict" with nothing behind it would put
      // three unanswered claims on a card.
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.outcome',
        attributes: {
          'peer.hostname': 'pharma.conf-apps.superprotocol.dev',
          outcome: 'ADMITTED',
          stage: 'boundary.admitted',
          reason: 'Permitted by clinic-aggregates.',
          'exchange.hash': `sha256/${'C'.repeat(43)}`,
          side: 'responder',
        },
      });

      expect(projection.peers).toEqual([]);
      // The outcome itself is kept: it is this node's own decision.
      expect(projection.outcomes).toHaveLength(1);
      expect(projection.outcomes[0]).toMatchObject({ side: 'responder', outcome: 'ADMITTED' });
    });

    it('does not invent a peer from a passport refusal either', () => {
      // A chain this node would not accept is a refusal about a *request*
      // (SUP-1247), reached after the gate attested the caller and without this
      // node verifying anything. Published as a verdict it would be an outbound
      // verification that never ran — and, being the newest verdict about that
      // caller, the one the board picks, with no observed digest and no card.
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.outcome',
        attributes: {
          'peer.hostname': 'pharma.conf-apps.superprotocol.dev',
          outcome: 'BLOCKED',
          stage: 'passport.claims',
          reason: 'passport.scope-widened: the presented chain widens the scope it was granted',
          'exchange.hash': `sha256/${'H'.repeat(43)}`,
          side: 'responder',
        },
      });

      expect(projection.peers).toEqual([]);
      expect(projection.outcomes).toHaveLength(1);
      expect(projection.outcomes[0]).toMatchObject({ outcome: 'BLOCKED', stage: 'passport.claims' });
    });

    it('does record a peer from an attestation refusal, which is a verdict about it', () => {
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.outcome',
        attributes: {
          'peer.hostname': 'lab-c.conf-apps.superprotocol.dev',
          outcome: 'BLOCKED',
          stage: 'attestation.digest',
          reason: 'digest.not-approved: a digest this organization has not approved',
          'exchange.hash': `sha256/${'D'.repeat(43)}`,
          side: 'requester',
        },
      });

      expect(projection.peers[0]).toMatchObject({ attestation: 'BLOCKED', stage: 'attestation.digest' });
    });
  });

  describe('outcomes and evaluations', () => {
    it('joins an evaluation to its outcome on the exchange hash, not on arrival order', () => {
      const projection = new SessionProjection();
      const first = `sha256/${'E'.repeat(43)}`;
      const second = `sha256/${'F'.repeat(43)}`;

      for (const [hash, policy] of [
        [first, 'clinic-aggregates'],
        [second, 'within-passport-ceiling'],
      ] as const) {
        observe(projection, {
          name: 'handshake.policy.evaluate',
          attributes: {
            'exchange.hash': hash,
            'cedar.decision': policy === 'clinic-aggregates' ? 'allow' : 'deny',
            'cedar.diagnostics': [policy],
            'cedar.engine_version': '4.16.0',
            side: 'requester',
            round: 0,
          },
        });
      }

      expect(projection.evaluationsFor(first)[0]).toMatchObject({
        decision: 'permit',
        policyIds: ['clinic-aggregates'],
      });
      expect(projection.evaluationsFor(second)[0]).toMatchObject({
        decision: 'deny',
        policyIds: ['within-passport-ceiling'],
      });
      expect(projection.evaluationsFor('sha256/unknown')).toEqual([]);
    });

    it('keeps the counter-proposal the outcome recorded', () => {
      const projection = new SessionProjection();

      observe(projection, {
        name: 'handshake.outcome',
        attributes: {
          'peer.hostname': 'lab-b.conf-apps.superprotocol.dev',
          outcome: 'DECLINED',
          stage: 'boundary.counter-proposal',
          reason: 'counter-proposal of 50: Forbidden by within-passport-ceiling.',
          'exchange.hash': `sha256/${'G'.repeat(43)}`,
          side: 'requester',
          'counter.field': 'minSampleSize',
          'counter.from': 10,
          'counter.to': 50,
        },
      });

      expect(projection.outcomes[0]?.counter).toEqual({ field: 'minSampleSize', from: 10, to: 50 });
    });

    it('ignores an outcome that names no peer and no exchange', () => {
      const projection = new SessionProjection();

      observe(projection, { name: 'handshake.outcome', attributes: { outcome: 'ERROR' } });

      expect(projection.outcomes).toEqual([]);
      expect(projection.peers).toEqual([]);
    });
  });

  describe('the perimeter', () => {
    it('records a message that crossed, and not one the gateway refused', () => {
      const projection = new SessionProjection();
      const hash = 'b'.repeat(64);

      observe(projection, {
        name: 'egress.message',
        attributes: {
          'egress.decision': 'allow',
          'message.schema': 'CohortResult',
          'message.hash': hash,
          'egress.k': 10,
          'egress.width': 20,
        },
      });
      observe(projection, {
        name: 'egress.message',
        attributes: {
          'egress.decision': 'reject',
          'message.schema': 'CohortResult',
          'message.hash': '',
          'egress.rule': 'k-threshold',
        },
      });

      expect(projection.crossings).toEqual([
        expect.objectContaining({ direction: 'out', schema: 'CohortResult', hash, k: 10, width: 20 }),
      ]);
    });

    it('counts model calls from their own spans', () => {
      const projection = new SessionProjection();

      observe(projection, { name: 'agent.model.call', attributes: { 'model.name': 'qwen' } });
      observe(projection, { name: 'agent.model.call', attributes: { 'model.name': 'qwen' } });

      expect(projection.modelCalls).toBe(2);
      expect(projection.inside.get('model-call')).toBe(2);
      // No PSI row from a `psi.run` span: what that span records is a run that
      // finished, and what stays inside the perimeter is the computation, which
      // nothing counts yet.
      expect(projection.inside.get('psi-round')).toBeUndefined();
    });

    it('reads a PSI run from the attributes its receipt actually carries', () => {
      // The span SUP-1246 writes, exactly: protocol, library, this side's input
      // size as a bucket, the result's hash and which half of the protocol ran.
      const projection = new SessionProjection();

      observe(projection, {
        name: 'psi.run',
        attributes: {
          'psi.protocol': 'ecdh-psi-p256',
          'psi.library_version': '@openmined/psi.js@2.0.6',
          'psi.input_size_self_bucket': '100-1000',
          'psi.result_hash': 'c'.repeat(64),
          'psi.side': 'client',
        },
      });

      expect(projection.psi).toEqual({
        failed: false,
        protocol: 'ecdh-psi-p256',
        libraryVersion: '@openmined/psi.js@2.0.6',
        side: 'client',
        selfSizeBucket: '100-1000',
        resultHash: 'c'.repeat(64),
      });
      // The cardinality is not on the receipt and is not invented from one.
      expect(projection.psiMatches).toBeNull();
    });

    it('marks a run that failed, which the span status is the only record of', () => {
      const projection = new SessionProjection();

      observe(projection, {
        name: 'psi.run',
        attributes: { 'psi.protocol': 'ecdh-psi-p256', 'psi.result_hash': 'd'.repeat(64) },
        status: 'error',
      });

      expect(projection.psi?.failed).toBe(true);
    });

    it('takes the intersection size from the node, because the receipt carries its hash', () => {
      const projection = new SessionProjection();

      projection.psiMatched(42);

      expect(projection.psiMatches).toBe(42);
    });

    it("takes the agent's conclusion from the node, because no receipt carries it", () => {
      const projection = new SessionProjection();

      projection.concluded('Biomarker X is not in these records; a laboratory is needed.');

      expect(projection.agentConclusion).toBe('Biomarker X is not in these records; a laboratory is needed.');
    });
  });
});
