import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hexDigest, isEnvironmentReason, PinnedChannel } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { HandshakeDecision } from '@cohort-agent/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import { CLINIC_DATASET, LAB_A_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import { Cohort, type Peer } from '../testing/cohort.js';
import type { RecordingReceipts } from '../testing/recording-receipts.js';

/**
 * What starts a session on a real deployment, and what carries an answer back.
 *
 * The SUP-1269 decision, exercised: on `cohort-dev` nothing outside a Pod can reach
 * `/internal/*`, so the node that holds a study brief is the thing that begins the first act. It
 * waits until its own gate and the peer's gate serve an identity document — a deployment that is
 * not serving yet is a retry, not a failure — then attests the peer, evaluates its own proposal
 * against its own boundary, handshakes, and sends the criteria.
 */
describe('the node starts its own session', () => {
  let cohort: Cohort | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    await cohort?.stop();
    cohort = null;
  });

  /** A brief addressed to the Clinic, with the attribute classes a case needs. */
  function briefWith(attributeClasses: readonly string[]): string {
    const brief = JSON.parse(readFileSync(PHARMA_BRIEF, 'utf8')) as Record<string, unknown>;
    const path = join(mkdtempSync(join(tmpdir(), 'cohort-brief-')), 'study-brief.json');
    writeFileSync(path, JSON.stringify({ ...brief, attributeClasses: [...attributeClasses] }, null, 2));
    return path;
  }

  const start = async (studyBrief: string) =>
    await Cohort.start(['pharma', 'clinic'], {
      datasets: { clinic: CLINIC_DATASET },
      studyBriefs: { pharma: studyBrief },
      models: { clinic: new DeterministicModel() },
    });

  /**
   * One refusal for the first handshake this node makes, and the real service for every one after.
   *
   * The refusals SUP-1285 was filed on are a peer's gate relaying what *its* verifier saw of us, so
   * they cannot be arranged by taking a host away — the host in the message is this node's own, and
   * it is answering. Standing in for one attempt is also what makes the case deterministic: what is
   * under test is which refusals the driver asks again about, and the retry has to land on the real
   * gate for the arc to be able to finish at all.
   *
   * `addressedTo` narrows it to the first handshake made to one organization, for a case about a
   * peer that is not the first this node asks.
   */
  function refuseFirstHandshakeOf(peer: Peer, refusal: HandshakeDecision, addressedTo?: string): void {
    const initiate = peer.handshake.initiate.bind(peer.handshake);
    let refused = false;
    vi.spyOn(peer.handshake, 'initiate').mockImplementation(async (args) => {
      if (refused || (addressedTo !== undefined && args.peerOrganization !== addressedTo)) {
        return await initiate(args);
      }
      refused = true;
      return refusal;
    });
  }

  it('waits for a peer and gives up without sending anything', async () => {
    cohort = await start(PHARMA_BRIEF);
    const pharma = cohort.peer('pharma');
    // The cloud gateway in front of the Clinic goes away: its hostname stops answering at all,
    // which is what an unpublished cluster space looks like from outside.
    await cohort.peer('clinic').fake.close();

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('readiness');
    // It retried rather than failing on the first unanswered request.
    expect(pharma.driver.readinessAttempts).toBeGreaterThan(2);
    // And nothing was sent: no handshake was started, so no message was evaluated at all.
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toEqual([]);
    expect(cohort.peer('clinic').nodeRequests).toEqual([]);
  }, 60_000);

  /**
   * SUP-1279, the measured case: the Clinic's hostname answers evidence with 200 while its
   * application is down.
   *
   * `/.well-known/swarm-evidence` is answered by the platform ingress in front of the application,
   * so it keeps answering while the cluster space is unpublished and while nothing is serving
   * behind it. A readiness probe on that path was true almost immediately and said nothing about
   * whether a handshake could succeed — on `cohort-dev` a peer answered evidence 200 and
   * `identity.json` 404 in the same second, and the opening act BLOCKED at `attestation.identity`.
   * The probe is on this application's own document now, so the same host is simply not ready.
   */
  it('is not satisfied by a hostname that only answers the platform’s evidence', async () => {
    cohort = await start(PHARMA_BRIEF);
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    // The gateway stays up and the fixture keeps serving the platform's evidence on it; everything
    // the application would answer now goes to a port nothing listens on.
    clinic.fake.forwardTo(INGRESS_ONLY);

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('readiness');
    expect(pharma.driver.readinessAttempts).toBeGreaterThan(2);
    // The handshake was never started, so nothing crossed and nothing was evaluated.
    expect(pharma.driver.handshakeAttempts).toBe(0);
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toEqual([]);
    expect(clinic.nodeRequests).toEqual([]);

    // And the thing the old probe read was answering the whole time, which is why it passed.
    const channel = new PinnedChannel({
      hostname: clinic.hostname,
      port: clinic.fake.port,
      tlsCa: [clinic.fake.tlsRootPem],
      connectAddress: '127.0.0.1',
    });
    try {
      const evidence = await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
      expect(evidence.status).toBe(200);
    } finally {
      await channel.close();
    }
  }, 60_000);

  /**
   * The same host, with its application arriving part-way through the readiness window.
   *
   * This is the sequence a real pair comes up in, and the one that cost SUP-1248 three runs: each
   * node got exactly one attempt, at the moment its own Pod happened to boot, against a peer whose
   * publication it could not observe. The wait is what makes the order of publication stop
   * mattering.
   */
  it('opens the act once the peer’s application arrives', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    clinic.fake.forwardTo(INGRESS_ONLY);

    const opening = pharma.driver.openingAct();
    const arrival = setTimeout(() => clinic.fake.forwardTo(clinic.gateOrigin), 300);
    try {
      const [outcome] = await opening;
      expect(outcome?.stage).toBe('criteria-sent');
      expect(pharma.driver.readinessAttempts).toBeGreaterThan(2);
      // The Clinic's agent reads off the request, so the run is let finish before the fixtures it
      // reads through are torn down.
      await clinic.sessionState.quiet();
    } finally {
      clearTimeout(arrival);
    }
  }, 120_000);

  /**
   * A refusal that is the environment's answer and not the peer's is asked again.
   *
   * A readiness probe can only be true of a moment, so the window has to cover the handshake too:
   * all three runs SUP-1279 measured refused at `pin.transport` or `identity.fetch`, and each would
   * have succeeded on its own a few seconds later. Here the gateway answers for the platform and
   * for a document the gate publishes while the handshake endpoints behind it 404 — the state the
   * probe cannot exclude, because it can only be true of the moment it ran. Each refused attempt
   * discards the channel, so the verdict the fixture's own document earned does not survive into
   * the attempt that reaches the real gate.
   */
  it('asks again after a refusal the environment produced', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    clinic.fake.forwardTo(null);

    let settled = false;
    const opening = pharma.driver.openingAct().finally(() => {
      settled = true;
    });
    // The Clinic's application arriving behind its gateway. Driven off the refusal the node
    // actually got rather than a wall-clock timer: a timer races the first attempt, and an arrival
    // that landed before it would admit that attempt and leave the retry path untested (SUP-1413).
    const arrival = (async () => {
      while (!settled && pharma.driver.handshakeAttempts < 2) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      clinic.fake.forwardTo(clinic.gateOrigin);
    })();

    const [outcome] = await opening;
    await arrival;
    expect(outcome?.stage).toBe('criteria-sent');
    expect(pharma.driver.handshakeAttempts).toBeGreaterThan(1);
    // One criteria message for the attempt that was ADMITTED, and none for the refused ones.
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toHaveLength(1);
    await clinic.sessionState.quiet();
  }, 120_000);

  /**
   * A peer that has just been published serves a bundle as old as the time it spent dark.
   *
   * The platform re-signs a cluster space's evidence continuously and pauses while the space is
   * unpublished, so for a few seconds after it is published again the space serves the bundle it
   * last issued before going dark. A probe that sees `identity.json` turn 200 in that gap reads it
   * on the first attempt: measured on `cohort-dev` as `bundle age 380159ms exceeds
   * maxBundleAge=300000ms`, to the second the length of the unpublish. That is the environment's
   * answer and not the peer's — the bundle is fresh again ~30 s later — so it is asked again, and
   * the attempt after the refresh is ADMITTED (SUP-1281).
   */
  it('asks again after a peer that was just published served a stale bundle', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    // The bundle the Clinic's space last issued before it went dark, at the age SUP-1281 measured.
    await clinic.fake.republishForCurrentLeaf(new Date(Date.now() - 380_159));

    let settled = false;
    const opening = pharma.driver.openingAct().finally(() => {
      settled = true;
    });
    // The platform's re-signing loop resuming a few seconds after the space is published. Driven
    // off the refusal the node actually got rather than a wall-clock timer: a timer races the first
    // attempt, and a refresh that landed before it would leave the retry path untested.
    const refresh = (async () => {
      while (!settled && pharma.driver.handshakeAttempts < 2) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await clinic.fake.republishForCurrentLeaf();
    })();

    const [outcome] = await opening;
    await refresh;
    expect(outcome?.stage).toBe('criteria-sent');
    expect(pharma.driver.handshakeAttempts).toBeGreaterThan(1);
    // One criteria message for the attempt that was ADMITTED, and none for the refused ones.
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toHaveLength(1);
    await clinic.sessionState.quiet();
  }, 120_000);

  /**
   * And the other half of the freshness check stays final.
   *
   * A bundle dated ahead of this verifier's clock beyond the allowed skew is a producer that is
   * wrong rather than late: waiting only makes it further ahead. The two used to share one code,
   * which is why splitting them is what lets the first be retried (SUP-1281).
   */
  it('does not ask again about a peer whose evidence is dated in the future', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    await clinic.fake.republishForCurrentLeaf(new Date(Date.now() + 15 * 60_000));

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome).toMatchObject({
      stage: 'handshake',
      decision: { outcome: 'BLOCKED', stage: 'attestation.evidence' },
    });
    expect(outcome?.decision?.reason).toContain('evidence.issued-in-future');
    expect(pharma.driver.handshakeAttempts).toBe(1);
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toEqual([]);
  }, 60_000);

  /**
   * The same condition, as the refusal `OutboundHandshakeService` hands back for it.
   *
   * The attestation pipeline codes a transport failure (`pin.transport`, `identity.fetch`) and the
   * protocol steps after it did not, so a gate that is not serving the handshake yet came back as
   * `error.protocol` with nothing but prose — the SUP-1279 failure moved one step later, and the
   * node went idle on it just the same.
   */
  it('codes a gate that is not serving the handshake as a transport refusal', async () => {
    cohort = await start(PHARMA_BRIEF);
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    clinic.fake.forwardTo(null);

    const decision = await pharma.handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: pharma.pharmaAgent.brief.datasetId,
      proposal: pharma.pharmaAgent.proposal(),
    });
    expect(decision.outcome).toBe('ERROR');
    expect(isEnvironmentReason(decision.reason)).toBe(true);
    expect(decision.reason).toContain('the hello to');
  }, 60_000);

  /**
   * And a refusal that *is* the peer's answer stays final.
   *
   * The whole point of the handshake is to produce one: a DECLINED from either boundary engine, a
   * digest the officer has not approved, an identity document that does not verify. Asking again
   * would turn a boundary decision into a poll, so the window applies to transport refusals and to
   * nothing else.
   */
  it('does not ask again after a refusal the peer produced', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');

    vi.spyOn(pharma.handshake, 'initiate').mockResolvedValue({
      outcome: 'DECLINED',
      stage: 'boundary.responder',
      reason: 'the purpose is not one this dataset is held for',
      exchangeHash: `sha256/${'A'.repeat(43)}`,
    } satisfies HandshakeDecision);

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome).toMatchObject({ stage: 'handshake', decision: { outcome: 'DECLINED' } });
    expect(pharma.driver.handshakeAttempts).toBe(1);
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toEqual([]);
  }, 60_000);

  /**
   * The other half of answering off the request: when the Clinic can answer on its own, the result
   * travels as a message of its own, over a session the Clinic opens in the other direction —
   * because the request the criteria arrived on was acknowledged long before there was anything to
   * say. Pharma reads it with the same consumer a laboratory-backed result will reach.
   */
  it('carries a cohort result back, and Pharma reads it', async () => {
    // No biomarker class, so the Clinic's own notes answer the whole question.
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    await clinic.sessionState.quiet();

    const assessment = clinic.sessionState.assessment(hexDigest(outcome?.decision?.exchangeHash ?? ''));
    expect(assessment?.decision).toBe('answerable');
    expect(assessment?.missingAttributeClasses).toEqual([]);

    // The Clinic's own handshake to Pharma, then the result through its gateway.
    const sent = (clinic.receipts as RecordingReceipts)
      .named(SPAN.egressMessage)
      .filter((span) => span.attributes['message.schema'] === 'CohortResult');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.attributes['egress.decision']).toBe('allow');
    expect(sent[0]?.attributes['egress.k']).toBe(10);
    expect(sent[0]?.attributes['egress.width']).toBe(20);

    const verdict = pharma.sessionState.verdicts.at(-1);
    expect(verdict).toMatchObject({
      studyId: 'sp-demo-01',
      verdict: 'feasible',
      // 47 at k = 10 and a width of 20 is the bucket the gateway produced; Pharma never sees 47.
      cohortSize: { low: 40, high: 60, width: 20 },
    });
    // Pharma is told a bucket and never the count: 47 is the Clinic's own number and stays inside
    // its perimeter. Asserted over the values, because a hash in the same document happens to
    // contain those two digits.
    const numbers: number[] = [];
    JSON.stringify(verdict, (_key, value) => {
      if (typeof value === 'number') numbers.push(value);
      return value as unknown;
    });
    expect(numbers).not.toContain(47);
  }, 120_000);

  /**
   * The same refusal, on the leg the whole run is addressed to (SUP-1285).
   *
   * Measured on `cohort-dev`: the Clinic reached a conclusion, opened the session its
   * `CohortResult` travels back over, and the sponsor's gate refused it at `attestation.tls-pin`
   * because the *peer's* verifier could not read the Clinic's evidence — the Clinic's own hostname
   * in the message, relayed back as the handshake's outcome. From outside the cluster the same
   * endpoint answered 200 in about a second throughout. That refusal is `pin.transport`, it is in
   * `ENVIRONMENT_REASONS`, and after the opening act it used to be final for the life of the
   * exchange: the Clinic sat on `psi: done` for ten minutes and the sponsor's board showed nothing,
   * which to a viewer is the run having failed. It is asked again now, on the opening act's terms.
   */
  it('asks again when the result’s own handshake is refused by the environment', async () => {
    // No biomarker class, so the Clinic answers from its own notes and the result leg is the first
    // handshake it makes — which is what the refusal below lands on.
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    refuseFirstHandshakeOf(clinic, {
      outcome: 'BLOCKED',
      stage: 'attestation.tls-pin',
      reason: `pin.transport: https://${clinic.hostname}/.well-known/swarm-evidence could not be read: fetch failed`,
      exchangeHash: `sha256/${'A'.repeat(43)}`,
    });

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    await clinic.sessionState.quiet();

    // The result reached the one screen the arc is addressed to, which is what was lost.
    const sent = (clinic.receipts as RecordingReceipts)
      .named(SPAN.egressMessage)
      .filter((span) => span.attributes['message.schema'] === 'CohortResult');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.attributes['egress.decision']).toBe('allow');
    expect(pharma.sessionState.verdicts.at(-1)).toMatchObject({
      verdict: 'feasible',
      cohortSize: { low: 40, high: 60, width: 20 },
    });
    // And it took asking again, rather than one `CohortCriteria` that happened to arrive late
    // enough: no second one was ever sent.
    expect(clinic.driver.handshakeAttempts).toBeGreaterThan(1);
    expect(pharma.driver.handshakeAttempts).toBe(1);
  }, 120_000);

  /**
   * And a mid-arc refusal that **is** the peer's answer stays final, for the same reason the
   * opening act's does: asking again would turn a boundary decision into a poll.
   */
  it('does not ask again when the result’s own handshake is the peer’s answer', async () => {
    cohort = await start(briefWith(['dx.c50', 'age.band']));
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    refuseFirstHandshakeOf(clinic, {
      outcome: 'DECLINED',
      stage: 'boundary.responder',
      reason: 'the purpose is not one this dataset is held for',
      exchangeHash: `sha256/${'A'.repeat(43)}`,
    });

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    await clinic.sessionState.quiet();

    expect(clinic.driver.handshakeAttempts).toBe(1);
    expect(
      (clinic.receipts as RecordingReceipts)
        .named(SPAN.egressMessage)
        .filter((span) => span.attributes['message.schema'] === 'CohortResult'),
    ).toEqual([]);
    expect(pharma.sessionState.verdicts).toEqual([]);
  }, 120_000);

  /**
   * The other mid-arc handshake — the laboratory leg — on the same terms (SUP-1285).
   *
   * The second refusal of the measured window landed here: `clinic → lab-a BLOCKED
   * attestation.tls-pin`, and the Clinic reported nothing for the fifteen minutes that followed.
   * The leg is retried and the arc completes on its own, intersection and all, with no second
   * `CohortCriteria` to drive it.
   */
  it('asks again when a laboratory leg is refused by the environment', async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a'], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    const labA = cohort.peer('lab-a');
    // The committed brief names biomarker X, which no note reports, so the first handshake the
    // Clinic makes is the laboratory's.
    refuseFirstHandshakeOf(clinic, {
      outcome: 'BLOCKED',
      stage: 'attestation.tls-pin',
      reason: `pin.transport: https://${clinic.hostname}/.well-known/swarm-evidence could not be read: fetch failed`,
      exchangeHash: `sha256/${'A'.repeat(43)}`,
    });

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    await clinic.sessionState.quiet();

    expect(clinic.sessionState.assessment(hexDigest(outcome?.decision?.exchangeHash ?? ''))?.decision).toBe(
      'needs-lab',
    );
    // The intersection ran against the laboratory that was refused the first time, and its
    // cardinality reached Pharma as a bucket.
    expect((labA.receipts as RecordingReceipts).named(SPAN.psiRun)).toHaveLength(1);
    expect(pharma.sessionState.verdicts.at(-1)).toMatchObject({ verdict: 'feasible' });
    // Three handshakes at least: the laboratory's refused one, the one that replaced it, and the
    // result's own — all of them the Clinic's, on one `CohortCriteria`.
    expect(clinic.driver.handshakeAttempts).toBeGreaterThan(2);
    expect(pharma.driver.handshakeAttempts).toBe(1);
  }, 240_000);

  /**
   * And so is a laboratory asked after another has already admitted the exchange (SUP-1288).
   *
   * SUP-1285 gave that one a single attempt, on the shape the driver had then: the data leg ran
   * inside the peer loop, so by the time a later laboratory was handshaked a result was already
   * owed and holding its handshake open only delayed it. SUP-1277 moved every handshake ahead of
   * the leg, and with it the reason: while this pass is on nothing has been reported and nothing
   * can be, so a retry delays no result — and the outcome is still worth having twice over. It is
   * one of the three scenes the recording is built around, and it is a candidate for the leg, which
   * falls to the next ADMITTED laboratory when the first does not complete its run.
   *
   * So the transient lands on Lab B, which Lab A has already been admitted ahead of. The stand-in
   * writes no receipt of its own — a single attempt would leave the Clinic with no outcome for Lab
   * B at all — so Lab B's own answer being on the session is the driver having asked again.
   */
  it('asks again when a laboratory after an admitted one is refused by the environment', async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a', 'lab-b'], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    const pharma = cohort.peer('pharma');
    const clinic = cohort.peer('clinic');
    const labA = cohort.peer('lab-a');
    const labB = cohort.peer('lab-b');
    refuseFirstHandshakeOf(
      clinic,
      {
        outcome: 'BLOCKED',
        stage: 'attestation.tls-pin',
        reason: `pin.transport: https://${clinic.hostname}/.well-known/swarm-evidence could not be read: fetch failed`,
        exchangeHash: `sha256/${'A'.repeat(43)}`,
      },
      'lab-b',
    );

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    await clinic.sessionState.quiet();

    // Lab B's scene, as the pack's own floor of 50 decides it and not as the transient coded it.
    const outcomes = (clinic.receipts as RecordingReceipts)
      .named(SPAN.handshakeOutcome)
      .filter((span) => span.attributes.side === 'requester' && span.attributes['peer.hostname'] === labB.hostname);
    expect(outcomes.map((span) => [span.attributes.outcome, span.attributes.stage])).toEqual([
      ['DECLINED', 'boundary.counter-proposal'],
    ]);
    // And the arc the handshake pass was holding up still finished, over Lab A.
    expect((labA.receipts as RecordingReceipts).named(SPAN.psiRun)).toHaveLength(1);
    expect(pharma.sessionState.verdicts.at(-1)).toMatchObject({ verdict: 'feasible' });
  }, 240_000);

  /**
   * A brief addressed to an organization the pack does not know is a configuration error, not a
   * refusal: the pack is what says where a peer is, and the driver says so instead of trying to
   * reach a hostname nobody declared.
   */
  it('refuses a brief addressed to an organization the pack does not know', async () => {
    const brief = JSON.parse(readFileSync(PHARMA_BRIEF, 'utf8')) as Record<string, unknown>;
    const path = join(mkdtempSync(join(tmpdir(), 'cohort-brief-')), 'study-brief.json');
    writeFileSync(path, JSON.stringify({ ...brief, peerOrganizations: ['registry'] }, null, 2));

    cohort = await start(path);
    const [outcome] = await cohort.peer('pharma').driver.openingAct();
    expect(outcome).toMatchObject({ organization: 'registry', stage: 'error' });
    expect(outcome?.detail).toMatch(/not a peer/);
  }, 60_000);
});

/** A port nothing listens on: the application behind the cloud gateway, not serving. */
const INGRESS_ONLY = 'http://127.0.0.1:1';
