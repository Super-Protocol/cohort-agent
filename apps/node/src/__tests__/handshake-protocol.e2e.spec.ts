import { exchangeHash } from '@cohort-agent/boundary';
import { signHandshakeProof } from '@cohort-agent/peer-attestation';
import type { ExchangeRequest } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NodeIdentityService } from '../identity/node-identity.service.js';
import { CLINIC_PROPOSAL, Cohort, hostnameOf, readCommittedPack, rootPassportFor } from '../testing/index.js';

/**
 * The inbound handshake as a protocol: what a caller cannot do to a gate.
 *
 * These cases drive Lab A's real gate over HTTP with hand-built messages,
 * because the point of each of them is a message a well-behaved client would
 * never send. The Clinic's real node supplies the keys, so every signature here
 * is a real one.
 */
describe('the inbound handshake protocol', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['clinic', 'lab-a']);
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const gate = () => cohort.peer('lab-a').gateOrigin;

  const clinicRequest = (overrides: Record<string, unknown> = {}): ExchangeRequest => {
    const clinic = readCommittedPack('clinic');
    const digest = clinic.trust.boundary.evidenceDigest;
    return {
      subject: {
        type: 'agent',
        id: `spiffe://${hostnameOf('clinic')}/cohort-agent/node/${digest.slice(0, 12)}`,
        properties: { instance: 'i-01' },
      },
      action: { name: 'exchange' },
      resource: { type: 'dataset', id: 'clinic-records' },
      context: {
        ...CLINIC_PROPOSAL,
        // What the Clinic's own root passport carries: depth 0, under the bounds its officer
        // signed. The responder checks these three against the chain presented with them.
        passportDepth: 0,
        passportKMin: clinic.trust.boundary.passportScope.kMin,
        passportKMax: clinic.trust.boundary.passportScope.kMax,
        ...overrides,
      },
    } as ExchangeRequest;
  };

  const post = async (path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await fetch(`${gate()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  const clinicIdentity = () => cohort.peer('clinic').node.get(NodeIdentityService);

  /** The chain a correct Clinic would present with this request. */
  const passportFor = async (request: ExchangeRequest) =>
    await rootPassportFor({ from: cohort.peer('clinic'), to: cohort.peer('lab-a'), request });

  const hello = async (overrides: Record<string, unknown> = {}, request = clinicRequest()) =>
    await post('/a2a/handshake/hello', {
      callerHost: hostnameOf('clinic'),
      callerKeyId: clinicIdentity().identityKid,
      callerPolicyHash: readCommittedPack('clinic').trust.boundary.evidenceDigest,
      callerPolicySigner: readCommittedPack('clinic').officer.kid,
      exchangeHash: await exchangeHash(request),
      ...overrides,
    });

  it('rejects a hello that does not match the contract', async () => {
    const answer = await post('/a2a/handshake/hello', { callerHost: hostnameOf('clinic') });
    expect(answer.status).toBe(400);
  });

  it('blocks a caller whose hostname the pack does not name', async () => {
    const answer = await hello({ callerHost: 'stranger.example.org' });
    expect(answer.status).toBe(502);
    expect(answer.body.outcome).toBe('ERROR');
    expect(answer.body.reason).toBe('pack.peer-not-in-pack');
  });

  it('blocks a caller that names a key its identity document does not list', async () => {
    // The document the Clinic's node published lists one identity key; a caller
    // that names another has not proved possession of anything.
    const answer = await hello({ callerKeyId: 'some-other-key' });
    expect(answer.status).toBe(403);
    expect(answer.body.outcome).toBe('BLOCKED');
    expect(answer.body.reason).toBe('key-binding.key-not-listed');
  });

  it('challenges a caller the pack approves, and admits it once it proves possession', async () => {
    const request = clinicRequest();
    const challenged = await hello({}, request);
    expect(challenged.body.outcome).toBe('CHALLENGED');
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof(challenge, request),
      exchangeRequest: request,
      passportChain: await passportFor(request),
    });
    expect(answer.body.outcome).toBe('ADMITTED');
    expect(answer.body.sessionId).toBeTypeOf('string');
  });

  it('blocks a caller that presents no passport at all', async () => {
    // Without a chain the three passport fields of the context are a claim the caller made
    // about itself, and `within-passport-ceiling` would forbid nothing (ADR-005 item 4).
    const request = clinicRequest();
    const challenged = await hello({}, request);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof(challenge, request),
      exchangeRequest: request,
    });
    expect(answer.status).toBe(403);
    expect(answer.body.outcome).toBe('BLOCKED');
    const decision = answer.body.decision as Record<string, unknown>;
    expect(decision.stage).toBe('passport.pre-check');
    expect(String(decision.reason)).toContain('passport.missing');
  });

  it('blocks a passport that is bound to another request', async () => {
    // The hello, the proof and the passport all name one exchange hash. A chain minted for a
    // different request is not this session's, whatever else about it is in order.
    const request = clinicRequest();
    const elsewhere = await passportFor(clinicRequest({ minSampleSize: 11 }));
    const challenged = await hello({}, request);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof(challenge, request),
      exchangeRequest: request,
      passportChain: elsewhere,
    });
    expect(answer.body.outcome).toBe('BLOCKED');
    expect(String((answer.body.decision as Record<string, unknown>).reason)).toContain('passport.exchange-mismatch');
  });

  it('blocks a replayed proof, because a nonce is spent when it is claimed', async () => {
    const request = clinicRequest();
    const challenged = await hello({}, request);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };
    const body = {
      nonce: challenge.nonce,
      jws: await proof(challenge, request),
      exchangeRequest: request,
      passportChain: await passportFor(request),
    };

    expect((await post('/a2a/handshake/prove', body)).body.outcome).toBe('ADMITTED');
    const replay = await post('/a2a/handshake/prove', body);
    expect(replay.body.outcome).toBe('BLOCKED');
    expect(replay.body.reason).toBe('proof.nonce-unknown');
  });

  it('blocks a body that is not the request the hello announced', async () => {
    const announced = clinicRequest();
    const substituted = clinicRequest({ minSampleSize: 99 });
    const challenged = await hello({}, announced);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof(challenge, announced),
      exchangeRequest: substituted,
    });
    expect(answer.body.outcome).toBe('BLOCKED');
    expect(answer.body.reason).toBe('proof.binding-mismatch');
  });

  it('blocks a proof signed by a key that is not the published identity key', async () => {
    const request = clinicRequest();
    const challenged = await hello({}, request);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    // Lab A's own node signs it: a real ES256 signature by the wrong holder.
    const foreign = cohort.peer('lab-a').node.get(NodeIdentityService);
    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await foreign.signProof({
        nonce: challenge.nonce,
        calleeHost: challenge.calleeHost,
        callerHost: hostnameOf('clinic'),
        exchangeHash: await exchangeHash(request),
      }),
      exchangeRequest: request,
    });
    expect(answer.body.outcome).toBe('BLOCKED');
    expect(String(answer.body.reason).startsWith('proof.')).toBe(true);
  });

  it("blocks a proof bound to another node's hostname", async () => {
    const request = clinicRequest();
    const challenged = await hello({}, request);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };

    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof({ nonce: challenge.nonce, calleeHost: hostnameOf('clinic') }, request),
      exchangeRequest: request,
    });
    expect(answer.body.outcome).toBe('BLOCKED');
    expect(answer.body.reason).toBe('proof.binding-mismatch');
  });

  it('blocks a prove for a nonce the gate never issued', async () => {
    const answer = await post('/a2a/handshake/prove', {
      nonce: 'f'.repeat(43),
      jws: 'aaa.bbb.ccc',
      exchangeRequest: clinicRequest(),
    });
    expect(answer.body.outcome).toBe('BLOCKED');
  });

  it('errors on a request whose principal is not the attested caller, and admits no session', async () => {
    // Everything about the caller is right; only the subject of the request is
    // somebody else's. The gate cannot see that — it does not read the body — so
    // this is the node's check, and it has to be an ERROR rather than a refusal.
    const pharma = readCommittedPack('pharma').trust.boundary.evidenceDigest;
    const base = clinicRequest();
    const forged = {
      ...base,
      subject: {
        ...base.subject,
        id: `spiffe://${hostnameOf('pharma')}/cohort-agent/node/${pharma.slice(0, 12)}`,
      },
    } as ExchangeRequest;

    const sessions = cohort.peer('lab-a').sessions;
    const held = sessions.live();

    const challenged = await hello({}, forged);
    const challenge = challenged.body.challenge as { nonce: string; calleeHost: string };
    const answer = await post('/a2a/handshake/prove', {
      nonce: challenge.nonce,
      jws: await proof(challenge, forged),
      exchangeRequest: forged,
      passportChain: await passportFor(forged),
    });

    expect(answer.body.outcome).toBe('ERROR');
    // The gate relays a node that could not decide as its own `engine.failure`,
    // with the node's own reason in `detail` (SUP-1242).
    expect(answer.body.reason).toBe('engine.failure');
    expect(String(answer.body.detail)).toContain(`spiffe://${hostnameOf('pharma')}`);
    // And it admitted nothing: no id came back, and Lab A's store holds exactly
    // the sessions it held before. Looking up the id the answer carries proves
    // nothing — there is none, and the store answers `null` to an empty id
    // whatever it holds.
    expect(answer.body.sessionId).toBeUndefined();
    expect(sessions.live()).toEqual(held);
  });

  async function proof(challenge: { nonce: string; calleeHost: string }, request: ExchangeRequest): Promise<string> {
    return await clinicIdentity().signProof({
      nonce: challenge.nonce,
      calleeHost: challenge.calleeHost,
      callerHost: hostnameOf('clinic'),
      exchangeHash: await exchangeHash(request),
    });
  }

  void signHandshakeProof;
});
