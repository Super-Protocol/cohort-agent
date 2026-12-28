import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AdmittedSession, BudgetState } from '@cohort-agent/egress';
import { SPAN } from '@cohort-agent/receipts';
import type { CohortResult, HandshakeDecision, PsiRound } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { admittedSessionOf } from '../egress/admitted-session.js';
import { PsiRunGate } from '../psi/psi-run.gate.js';
import { PREPARED_RESPONDER_LIMIT, type PsiSessionError, PsiSessionService } from '../psi/psi-session.service.js';
import {
  CLINIC_PROPOSAL,
  Cohort,
  hostnameOf,
  type Peer,
  policySetWithout,
  readCommittedPack,
} from '../testing/index.js';

/**
 * The stage-3 acceptance: two admitted nodes compute an intersection neither of them revealed,
 * and the result reaches the next organization only through the egress gateway (SUP-1246).
 *
 * Nothing here is a fixture above the platform line. The handshake is the real one, the channel is
 * really pinned, the policy sets are the committed ones, and the protocol is
 * `@openmined/psi.js` 2.0.6 in the configuration SUP-1239 measured — no stub stands in for the
 * library anywhere. The intersection is known in advance only because both sides derive their
 * identifiers from the same generator, so a measured cardinality can be checked against arithmetic
 * instead of against itself.
 */
describe('private set intersection between two admitted nodes', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['clinic', 'lab-a', 'pharma']);
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const budget = (): BudgetState => ({ remainingForChain: 3, remainingForDay: 10 });

  /**
   * One PSI session: the Clinic proposes to a laboratory, the laboratory stands its responder half
   * up over its own identifiers, and the Clinic runs the protocol as the PSI client.
   */
  const session = async (args: {
    peer: string;
    clinic: { count: number; offset: number };
    laboratory: { count: number; offset: number };
  }) => {
    const handle = randomBytes(16).toString('hex');
    const decision = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: args.peer,
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    const clinicSession = await runnableSessionOf(cohort.peer('clinic'), decision, handle, args.peer, 'requester');
    const peerSession = await runnableSessionOf(cohort.peer(args.peer), decision, handle, 'clinic', 'responder');

    await psiOf(cohort.peer(args.peer)).prepareResponder({
      session: peerSession,
      identifiers: identifierSet(args.laboratory),
      peerSetSize: args.clinic.count,
    });

    const run = await psiOf(cohort.peer('clinic')).run({
      hostname: hostnameOf(args.peer),
      session: clinicSession,
      identifiers: identifierSet(args.clinic),
      peerSetSize: args.laboratory.count,
    });

    return { run, handle, clinicSession, peerSession, decision };
  };

  it('computes the cardinality of the intersection and nothing else', async () => {
    const clinic = { count: 120, offset: 0 };
    const laboratory = { count: 100, offset: 73 };
    expect(overlapOf(clinic, laboratory)).toBe(47);

    const { run } = await session({ peer: 'lab-a', clinic, laboratory });

    expect(run.cardinality).toBe(47);
    expect(run.facts).toEqual({
      protocol: 'ecdh-psi-p256',
      library: '@openmined/psi.js',
      libraryVersion: '2.0.6',
      dataStructure: 'raw',
      revealIntersection: false,
    });
  }, 60_000);

  it('leaves a psi.run receipt on both sides, and a result on only one of them', async () => {
    await session({ peer: 'lab-a', clinic: { count: 60, offset: 0 }, laboratory: { count: 60, offset: 20 } });

    const client = cohort.peer('clinic').receipts.named(SPAN.psiRun).at(-1);
    const server = cohort.peer('lab-a').receipts.named(SPAN.psiRun).at(-1);
    if (!client || !server) throw new Error('one of the two sides wrote no psi.run receipt');

    for (const receipt of [client, server]) {
      expect(receipt.attributes['psi.protocol']).toBe('ecdh-psi-p256');
      expect(receipt.attributes['psi.library_version']).toBe('2.0.6');
      // The decade, not the size: a receipt is published (architecture 5.4, ADR-008).
      expect(receipt.attributes['psi.input_size_self_bucket']).toBe('11-100');
    }
    expect(client.attributes['psi.side']).toBe('client');
    expect(server.attributes['psi.side']).toBe('server');

    // Only the client learns a cardinality in this mode, so only the client has a result to
    // commit to. The server's attribute is present and empty rather than absent.
    expect(client.attributes['psi.result_hash']).toMatch(/^[a-f0-9]{64}$/);
    expect(server.attributes['psi.result_hash']).toBe('');
  }, 60_000);

  it('records the Cedar decision that permitted the run, on both sides', async () => {
    await session({ peer: 'lab-a', clinic: { count: 30, offset: 0 }, laboratory: { count: 30, offset: 5 } });

    // One exchange is decided more than once — `Exchange` at the handshake, `RunPsi` before the
    // protocol runs on it — so the action is what tells the two evaluations apart in the bundle
    // and what `verify` replays a run against (SUP-1274, ADR-006).
    for (const organization of ['clinic', 'lab-a']) {
      const evaluations = cohort.peer(organization).receipts.named(SPAN.handshakePolicyEvaluate);
      const run = evaluations.filter((span) => span.attributes['cedar.action'] === 'RunPsi').at(-1);
      expect(run?.attributes['cedar.decision']).toBe('allow');
      expect(run?.attributes['cedar.diagnostics']).toEqual(['clinic-psi-run']);
      expect(run?.attributes['policy.hash']).toBe(
        cohort.peer(organization).node.get(BoundaryService).engine.policyHash,
      );
      // The handshake's own evaluation is still there and still names the other action.
      expect(evaluations.some((span) => span.attributes['cedar.action'] === 'Exchange')).toBe(true);
    }
    expect(
      cohort
        .peer('clinic')
        .receipts.named(SPAN.handshakePolicyEvaluate)
        .filter((span) => span.attributes['cedar.action'] === 'RunPsi')
        .at(-1)?.attributes.side,
    ).toBe('requester');
  }, 60_000);

  it('sends both rounds through the egress gateway, each side its own', async () => {
    const before = {
      clinic: cohort.peer('clinic').receipts.named(SPAN.egressMessage).length,
      laboratory: cohort.peer('lab-a').receipts.named(SPAN.egressMessage).length,
    };
    await session({ peer: 'lab-a', clinic: { count: 40, offset: 0 }, laboratory: { count: 40, offset: 10 } });

    const rounds = (peer: Peer, from: number) =>
      peer.receipts
        .named(SPAN.egressMessage)
        .slice(from)
        .filter((span) => span.attributes['message.schema'] === 'PsiRound');

    const outbound = rounds(cohort.peer('clinic'), before.clinic);
    const answer = rounds(cohort.peer('lab-a'), before.laboratory);
    expect(outbound).toHaveLength(1);
    expect(answer).toHaveLength(1);
    for (const receipt of [...outbound, ...answer]) {
      expect(receipt.attributes['egress.decision']).toBe('allow');
      expect(receipt.attributes['egress.k']).toBe(10);
      expect(receipt.attributes['message.hash']).toMatch(/^[a-f0-9]{64}$/);
    }
  }, 60_000);

  it('puts no identifier in the message that crossed', async () => {
    const clinic = { count: 50, offset: 0 };
    const { handle } = await session({ peer: 'lab-a', clinic, laboratory: { count: 50, offset: 25 } });

    // Read it back out of the session bundle rather than out of the sender: what a reader of the
    // recording can see is the thing the storyboard claims about (ADR-006 7.1).
    const round = await storedMessage<PsiRound>(cohort.peer('clinic'), 'PsiRound');
    expect(round.cohortHandle).toBe(handle);
    expect(round.round).toBe(1);
    expect(round.protocol).toBe('ecdh-psi-p256');
    // Sizes are deliberately absent from the schema, so there is nothing to assert away; the
    // identifiers are what must not be there.
    const wire = JSON.stringify(round);
    for (const identifier of identifierSet(clinic)) expect(wire).not.toContain(identifier);
  }, 60_000);

  it('reports a cohort above the admitted k as a bucket of the admitted width', async () => {
    const { run, clinicSession } = await session({
      peer: 'lab-a',
      clinic: { count: 120, offset: 0 },
      laboratory: { count: 100, offset: 73 },
    });

    // Pharma is a peer of the Clinic in the committed pack, so the result leaves over a channel
    // that was attested for this message and not over the one the PSI ran on.
    const pharma = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'pharma',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(pharma.outcome).toBe('ADMITTED');
    // A `CohortResult` needs the exchange's own output kind and no run, so this session is the
    // handshake's and is not put to the run gate.
    const toPharma = sessionOf(cohort.peer('clinic'), pharma, clinicSession.cohortHandle ?? '', 'pharma');

    const sent = await psiOf(cohort.peer('clinic')).reportCohortResult({
      session: toPharma,
      hostname: hostnameOf('pharma'),
      run,
      budget: budget(),
    });

    expect(sent.decision).toBe('allow');
    if (sent.decision !== 'allow') return;
    expect(sent.payload.messageType).toBe('CohortResult');
    if (sent.payload.messageType !== 'CohortResult') return;
    // 47 with k = 10 and width = 20: the gateway bucketed it, the node never did.
    expect(sent.payload.cohortSize).toEqual({ kind: 'range', low: 40, high: 60, width: 20 });
    expect(sent.receipt['egress.suppressed']).toBe(false);
    expect(sent.receipt['budget.remaining']).toBe(2);

    // ADR-006 verify step 8: the result names the run that produced it.
    const psiRun = cohort.peer('clinic').receipts.named(SPAN.psiRun).at(-1);
    expect(sent.payload.provenance.psiResultHash).toBe(run.resultHash);
    expect(sent.payload.provenance.psiResultHash).toBe(psiRun?.attributes['psi.result_hash']);
    expect(sent.payload.provenance.receiptSpanIds).toContain(psiRun?.spanId);
  }, 120_000);

  it('withholds a cohort below the admitted k', async () => {
    const clinic = { count: 120, offset: 0 };
    const laboratory = { count: 50, offset: 116 };
    expect(overlapOf(clinic, laboratory)).toBe(4);

    const { run, clinicSession } = await session({ peer: 'lab-a', clinic, laboratory });
    expect(run.cardinality).toBe(4);

    const sent = await psiOf(cohort.peer('clinic')).reportCohortResult({
      session: clinicSession,
      run,
      budget: budget(),
    });

    expect(sent.decision).toBe('allow');
    if (sent.decision !== 'allow' || sent.payload.messageType !== 'CohortResult') {
      throw new Error('the gateway did not produce a CohortResult');
    }
    // The message crosses and the number does not: a suppression marker names the threshold it
    // fell under and nothing about the count (ADR-004 rule 4).
    expect(sent.payload.cohortSize).toEqual({ kind: 'suppressed', k: 10 });
    expect(JSON.stringify(sent.payload)).not.toContain('"n"');
    expect(sent.receipt['egress.suppressed']).toBe(true);

    const stored = await storedMessage<CohortResult>(cohort.peer('clinic'), 'CohortResult');
    expect(stored.cohortSize).toEqual({ kind: 'suppressed', k: 10 });
  }, 120_000);

  it('answers nothing for a cohort handle it never prepared', async () => {
    const decision = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    const handle = randomBytes(16).toString('hex');
    const clinicSession = await runnableSessionOf(cohort.peer('clinic'), decision, handle, 'lab-a', 'requester');
    const answered = () =>
      cohort
        .peer('lab-a')
        .receipts.named(SPAN.psiRun)
        .filter((span) => span.attributes['psi.side'] === 'server').length;
    const before = answered();

    // Lab A has no responder for this handle, so there is nothing to answer with. The Clinic's
    // round 1 still leaves — it is a well-formed message on an admitted session — and the answer
    // is a refusal rather than a round 2.
    await expect(
      psiOf(cohort.peer('clinic')).run({
        hostname: hostnameOf('lab-a'),
        session: clinicSession,
        identifiers: identifierSet({ count: 20, offset: 0 }),
      }),
      // Across the real boundary the caller gets the one binding refusal and no hint of which of
      // the four facts about Lab A's state produced it.
    ).rejects.toThrow(/refused the round: refused: no PSI session of this node matches this round/);

    // And it ran nothing: an unprepared handle is not a session Lab A will start on demand.
    expect(answered()).toBe(before);
  }, 60_000);

  it('refuses a round whose exchange the session was not admitted for', async () => {
    const handle = randomBytes(16).toString('hex');
    const decision = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    const peerSession = await runnableSessionOf(cohort.peer('lab-a'), decision, handle, 'clinic', 'responder');
    await psiOf(cohort.peer('lab-a')).prepareResponder({
      session: peerSession,
      identifiers: identifierSet({ count: 20, offset: 0 }),
    });

    const round = (data: Record<string, unknown>) => ({
      kind: 'message',
      messageId: 'forged',
      role: 'agent',
      parts: [
        {
          kind: 'data',
          data: {
            messageType: 'PsiRound',
            exchangeHash: peerSession.exchangeHash,
            cohortHandle: handle,
            protocol: 'ecdh-psi-p256',
            round: 1,
            payload: 'AAAA',
            ...data,
          },
        },
      ],
    });
    const admitted = { sessionId: peerSession.sessionId, callerHost: hostnameOf('clinic') };

    // Four ways to be wrong — a handle nobody prepared, a wrong exchange, a wrong caller, a
    // wrong session — and one answer to all four. A cohort handle is in the published session
    // bundle, so four texts would let any admitted organization learn which cohorts are currently
    // prepared here. The distinction is on the error, which only the node and this suite read.
    const refusals = [
      {
        args: { ...admitted, envelope: round({ cohortHandle: randomBytes(16).toString('hex') }) },
        detail: /is prepared/,
      },
      { args: { ...admitted, envelope: round({ exchangeHash: 'f'.repeat(64) }) }, detail: /was not admitted for/ },
      { args: { ...admitted, callerHost: hostnameOf('pharma'), envelope: round({}) }, detail: /another peer/ },
      { args: { ...admitted, sessionId: 'some-other-session', envelope: round({}) }, detail: /not prepared on/ },
    ];
    for (const refusal of refusals) {
      const error = await psiOf(cohort.peer('lab-a'))
        .answerRound1(refusal.args)
        .then(
          () => undefined,
          (cause: unknown) => cause as PsiSessionError,
        );
      expect(error?.message).toBe('no PSI session of this node matches this round');
      expect(error?.detail).toMatch(refusal.detail);
    }

    // A schema refusal names the field and the rule, never the value: the reason travels to the
    // caller and into a log, and the validator is compiled without Ajv's verbose mode for exactly
    // that reason.
    const echoed = await psiOf(cohort.peer('lab-a'))
      .answerRound1({ ...admitted, envelope: round({ protocol: 'not-a-protocol-but-a-note-about-a-patient' }) })
      .then(
        () => undefined,
        (cause: unknown) => cause as Error,
      );
    expect(echoed?.message).toContain('not a PsiRound');
    expect(echoed?.message).not.toContain('patient');

    // None of the refusals reached the library, so the responder is still the one that was prepared:
    // a second prepare for the handle is refused because the first is still holding it.
    await expect(
      psiOf(cohort.peer('lab-a')).prepareResponder({
        session: peerSession,
        identifiers: identifierSet({ count: 20, offset: 0 }),
      }),
    ).rejects.toThrow(/already prepared/);
  }, 60_000);

  it('releases a spent key when the library refuses the round, rather than wedging the handle', async () => {
    const handle = randomBytes(16).toString('hex');
    const decision = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    const peerSession = await runnableSessionOf(cohort.peer('lab-a'), decision, handle, 'clinic', 'responder');
    const identifiers = identifierSet({ count: 20, offset: 0 });
    await psiOf(cohort.peer('lab-a')).prepareResponder({ session: peerSession, identifiers });

    // The library marks a party answered before it runs, so a round it refuses still spends the
    // key. Releasing only on success would leave a handle that can be neither answered nor
    // prepared again, with the key live until the process exits.
    await expect(
      psiOf(cohort.peer('lab-a')).answerRound1({
        sessionId: peerSession.sessionId,
        callerHost: hostnameOf('clinic'),
        envelope: {
          kind: 'message',
          messageId: 'bad-round',
          role: 'agent',
          parts: [
            {
              kind: 'data',
              data: {
                messageType: 'PsiRound',
                exchangeHash: peerSession.exchangeHash,
                cohortHandle: handle,
                protocol: 'ecdh-psi-p256',
                round: 1,
                payload: 'AQIDBAU=',
              },
            },
          ],
        },
      }),
    ).rejects.toThrow(/psi round-2/);

    // The step failed, so the receipt says so rather than reading as a normal refusal.
    const failed = cohort.peer('lab-a').receipts.named(SPAN.psiRun).at(-1);
    expect(failed?.status).toBe('error');
    expect(failed?.attributes['psi.side']).toBe('server');

    // And the handle is free: the same cohort can be prepared again.
    await expect(
      psiOf(cohort.peer('lab-a')).prepareResponder({ session: peerSession, identifiers }),
    ).resolves.toMatchObject({ protocol: 'ecdh-psi-p256' });
    psiOf(cohort.peer('lab-a')).release(handle);
  }, 60_000);

  it('releases a responder that was prepared and never used', async () => {
    // A `LabRequest` stands a responder up and round 1 follows within the same exchange. One that
    // never arrives must not pin a PSI key and this organization's whole identifier set for the
    // life of the process — an admitted peer gets a fresh cohort handle every handshake, so it
    // could ask without bound.
    const psi = psiOf(cohort.peer('lab-a'));
    const handles: string[] = [];
    for (let index = 0; index <= PREPARED_RESPONDER_LIMIT; index += 1) {
      const handle = randomBytes(16).toString('hex');
      handles.push(handle);
      const decision = await cohort.peer('clinic').handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      await psi.prepareResponder({
        session: await runnableSessionOf(cohort.peer('lab-a'), decision, handle, 'clinic', 'responder'),
        identifiers: identifierSet({ count: 4, offset: index }),
      });
    }

    // The oldest went when the limit was passed, and the newest is still there.
    const oldest = handles[0] ?? '';
    const newest = handles.at(-1) ?? '';
    const preparedFor = async (handle: string) =>
      await psi.prepareResponder({
        session: await runnableSessionOf(
          cohort.peer('lab-a'),
          await cohort.peer('clinic').handshake.initiate({
            peerOrganization: 'lab-a',
            datasetId: 'clinic-records',
            proposal: { ...CLINIC_PROPOSAL },
          }),
          handle,
          'clinic',
          'responder',
        ),
        identifiers: identifierSet({ count: 4, offset: 0 }),
      });
    await expect(preparedFor(oldest)).resolves.toMatchObject({ protocol: 'ecdh-psi-p256' });
    await expect(preparedFor(newest)).rejects.toThrow(/already prepared/);

    for (const handle of [...handles, oldest]) psi.release(handle);
  }, 120_000);

  it('refuses a second prepare for a handle whose first prepare is still computing', async () => {
    const handle = randomBytes(16).toString('hex');
    const decision = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    const peerSession = await runnableSessionOf(cohort.peer('lab-a'), decision, handle, 'clinic', 'responder');
    const prepare = () =>
      psiOf(cohort.peer('lab-a')).prepareResponder({
        session: peerSession,
        identifiers: identifierSet({ count: 300, offset: 0 }),
      });

    // Computing the setup message is the slow part of a prepare. A check that only looked at the
    // prepared map would let the second call start inside the first one's await and replace a
    // party whose key is already in use.
    const [first, second] = await Promise.allSettled([prepare(), prepare()]);
    expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = [first, second].find((outcome) => outcome.status === 'rejected');
    expect(String((rejected as PromiseRejectedResult).reason)).toMatch(/already prepared/);
    psiOf(cohort.peer('lab-a')).release(handle);
  }, 60_000);
});

/**
 * Running the protocol is a boundary crossing of its own, and therefore a decision of its own
 * (SUP-1274). An organization whose officer approved aggregates and never approved an intersection
 * admits the exchange and declines the run, and the two sides are symmetric: the client decides
 * before round 1 leaves and the responder before it prepares its half.
 *
 * Both organizations here run the committed boundary with `clinic-psi-run` taken out and re-signed
 * by the same officer key, so what is exercised is a real policy set that is one policy short —
 * not a relaxed loader and not a hand-written boundary.
 */
describe('a boundary that admits the exchange and not the run', () => {
  let narrowed: Cohort;

  beforeAll(async () => {
    const [clinic, labA] = await Promise.all([
      policySetWithout({ organization: 'clinic', policyId: 'clinic-psi-run' }),
      policySetWithout({ organization: 'lab-a', policyId: 'clinic-psi-run' }),
    ]);
    narrowed = await Cohort.start(['clinic', 'lab-a'], { policySets: { clinic, 'lab-a': labA } });
  }, 120_000);

  afterAll(async () => {
    await narrowed?.stop();
  });

  it('declines the run, leaves the scope unwidened, and lets no round or receipt follow', async () => {
    const clinic = narrowed.peer('clinic');
    const decision = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    // The question is still admitted: what this officer withheld is the intersection, not the
    // exchange, and the two outcomes are reached by two evaluations of the same request.
    expect(decision.outcome).toBe('ADMITTED');

    const session = sessionOf(clinic, decision, randomBytes(16).toString('hex'), 'lab-a');
    const run = await clinic.node.get(PsiRunGate).admit({ session, side: 'requester' });
    expect(run.outcome).toBe('DECLINED');
    if (run.outcome !== 'DECLINED') throw new Error('the run gate did not decline');
    // Cedar's own words for a deny with an empty reason set, which is the line the dashboard shows.
    expect(run.reason).toBe('No boundary policy permits the proposed exchange.');
    expect(session.scope.outputKinds).toEqual(['range']);

    // The refusal is on the record under the action it refused, so `verify` can replay why a run
    // was not allowed and not only why an exchange was admitted (SUP-1250).
    const evaluated = clinic.receipts.named(SPAN.handshakePolicyEvaluate).at(-1);
    expect(evaluated?.attributes['cedar.action']).toBe('RunPsi');
    expect(evaluated?.attributes['cedar.decision']).toBe('deny');

    // And nothing ran. The declined session is the only one there is, so a caller that went on
    // anyway reaches neither the library nor the network.
    await expect(
      psiOf(clinic).run({
        hostname: hostnameOf('lab-a'),
        session,
        identifiers: identifierSet({ count: 20, offset: 0 }),
      }),
    ).rejects.toThrow(/no PSI run is admitted/);
    expect(clinic.receipts.named(SPAN.psiRun)).toHaveLength(0);
    expect(
      clinic.receipts.named(SPAN.egressMessage).filter((span) => span.attributes['message.schema'] === 'PsiRound'),
    ).toHaveLength(0);
  }, 120_000);

  it("stands no responder up for a run the laboratory's own boundary declined", async () => {
    const laboratory = narrowed.peer('lab-a');
    const decision = await narrowed.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    const handle = randomBytes(16).toString('hex');
    const session = sessionOf(laboratory, decision, handle, 'clinic');
    const run = await laboratory.node.get(PsiRunGate).admit({ session, side: 'responder' });
    expect(run.outcome).toBe('DECLINED');

    // Preparing is what reads this organization's whole identifier set into a PSI party, so it is
    // refused on a session no ALLOW widened — the gate is not bypassable from inside the node.
    await expect(
      psiOf(laboratory).prepareResponder({ session, identifiers: identifierSet({ count: 20, offset: 0 }) }),
    ).rejects.toThrow(/no PSI run is admitted/);
    expect(laboratory.receipts.named(SPAN.psiRun)).toHaveLength(0);
  }, 120_000);
});

/** The egress gateway's view of what a handshake admitted, for one side of it. */
function sessionOf(
  peer: Peer,
  decision: HandshakeDecision,
  cohortHandle: string,
  peerOrganization: string,
): AdmittedSession {
  const digest = readCommittedPack(peerOrganization).trust.boundary.evidenceDigest;
  return admittedSessionOf({
    decision,
    proposal: CLINIC_PROPOSAL,
    peerSpiffeId: `spiffe://${hostnameOf(peerOrganization)}/cohort-agent/node/${digest.slice(0, 12)}`,
    cohortHandle,
    policyHash: peer.node.get(BoundaryService).engine.policyHash,
  }) satisfies AdmittedSession;
}

/**
 * The same session after this node's boundary has admitted a PSI run on it.
 *
 * `psi-cardinality` is in a session's scope only because Cedar permitted `RunPsi` on the admitted
 * exchange, so a suite that wants to run the protocol asks the gate for it exactly as the node
 * does (SUP-1274). Each side asks its own: the Clinic as the PSI client, the laboratory as the
 * server.
 */
async function runnableSessionOf(
  peer: Peer,
  decision: HandshakeDecision,
  cohortHandle: string,
  peerOrganization: string,
  side: 'requester' | 'responder',
): Promise<AdmittedSession> {
  const run = await peer.node
    .get(PsiRunGate)
    .admit({ session: sessionOf(peer, decision, cohortHandle, peerOrganization), side });
  if (run.outcome !== 'ADMITTED') {
    throw new Error(`the boundary of ${peer.organization} did not admit a PSI run: ${run.reason}`);
  }
  return run.session;
}

function psiOf(peer: Peer): PsiSessionService {
  return peer.node.get(PsiSessionService);
}

/** The last message of a schema this node's gateway allowed, read back out of its bundle. */
async function storedMessage<T>(peer: Peer, schema: string): Promise<T> {
  const hash = peer.receipts
    .named(SPAN.egressMessage)
    .filter((span) => span.attributes['message.schema'] === schema)
    .at(-1)?.attributes['message.hash'];
  if (typeof hash !== 'string' || hash === '') throw new Error(`no ${schema} crossed this node's boundary`);
  const sessionId = `s-${peer.organization}`;
  const path = join(peer.receiptsDirectory, sessionId, 'bundle', 'messages', `${hash}.json`);
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

const SALT = 'cohort-agent-test-v1';

/** The same generator on both sides, so the intersection is arithmetic rather than a claim. */
function identifierSet(set: { count: number; offset: number }): string[] {
  return Array.from({ length: set.count }, (_, index) =>
    createHash('sha256')
      .update(`${SALT}:${set.offset + index}`)
      .digest('hex'),
  );
}

function overlapOf(a: { count: number; offset: number }, b: { count: number; offset: number }): number {
  return Math.max(0, Math.min(a.offset + a.count, b.offset + b.count) - Math.max(a.offset, b.offset));
}
