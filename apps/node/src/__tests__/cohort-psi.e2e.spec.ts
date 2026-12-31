import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import {
  CLINIC_DATASET,
  LAB_A_DATASET,
  LAB_A_SHARED_WITH_CLINIC,
  PHARMA_BRIEF,
} from '../agent/__tests__/local-records.js';
import { ClinicAgentService } from '../agent/clinic-agent.service.js';
import type { CohortAssessment } from '../agent/contracts.js';
import { SessionViewService } from '../session/session-view.service.js';
import { Cohort, type Peer } from '../testing/cohort.js';
import type { RecordedSpan } from '../testing/recording-receipts.js';

/**
 * The whole arc, end to end over five real nodes: Pharma asks, the Clinic reads its own notes and
 * finds that biomarker X is in none of them, puts the same proposal to all three laboratories its
 * pack names, and the one that admits it supplies that attribute class through a private set
 * intersection, so the cohort size reaches Pharma as a range (SUP-1246 and SUP-1282 acceptance).
 *
 * The three outcomes come out of **one** `openingAct`, which is what the recording needs: Lab A
 * ADMITTED with the intersection, Lab B DECLINED after the counter-proposal, Lab C BLOCKED at the
 * digest, each decided where the design says it is decided and each with its own receipt on the
 * Clinic. `three-peers.e2e.spec.ts` proves the same three outcomes against proposals a suite puts
 * by hand; this one proves the driver reaches all three on its own, and that only one of them
 * yields a `CohortResult`.
 *
 * Nothing above the platform line is a fixture. Five real gate-and-node pairs with the committed
 * packs and officer-signed policy sets, real pinned channels, both Cedar engines, the real MCP
 * server, the real egress gateway and `@openmined/psi.js` itself. The model is the one stand-in,
 * because a test cannot predict a language model's prose — and what the agent does *with* a
 * completion is the real code.
 *
 * The intersection is **31** and that is arithmetic, not an assertion about itself: the corpus
 * generator drew 31 of Lab A's 900 identifiers from the Clinic's matching cohort and wrote the
 * count into the file's own header.
 *
 * What this suite does **not** show is that Lab A could not have learnt the Clinic's identifiers
 * some other way. It could: one image carries every organization's dataset so that one digest
 * serves every role, and the demonstration's pseudonymisation is a keyless hash of a guessable
 * record reference. That is a property of the corpus, not of the protocol — the *exchange* here
 * carries two opaque rounds and a bucketed count — and ADR-008 lists the sentence it rules out.
 */
describe('Pharma → Clinic → three laboratories: a cohort size out of an intersection', () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;
  let labA: Peer;
  let labB: Peer;
  let labC: Peer;
  let exchangeHash: string;
  let assessment: CohortAssessment;

  beforeAll(async () => {
    // Lab B and Lab C hold no dataset: neither is ever sent a `LabRequest`, because neither admits
    // the exchange. Lab C's unapproved digest is not arranged here either — it is the committed
    // pack's, the same one `three-peers.e2e.spec.ts` exercises.
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');
    labA = cohort.peer('lab-a');
    labB = cohort.peer('lab-b');
    labC = cohort.peer('lab-c');

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    exchangeHash = hexDigest(outcome?.decision?.exchangeHash ?? '');

    // The Clinic answers off the request: the acknowledgement came back long before the agent had
    // read a note, so the arc below is what runs after it.
    await clinic.sessionState.quiet();
    assessment = clinic.sessionState.assessment(exchangeHash) as CohortAssessment;
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  it('decides a laboratory is needed, because no note reports biomarker X', () => {
    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.labRequest).toEqual({ attributeClass: 'biomarker.x.presence' });
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
  });

  /** The Clinic's own outcome receipts for the laboratory leg, in the order it asked. */
  const laboratoryOutcomes = () =>
    clinic.receipts
      .named(SPAN.handshakeOutcome)
      .filter(
        (span) =>
          span.attributes.side === 'requester' &&
          [labA.hostname, labB.hostname, labC.hostname].includes(String(span.attributes['peer.hostname'])),
      );

  it('handshakes every laboratory its pack names, in pack order', () => {
    // One `openingAct`, three laboratories, three outcomes — none of them arranged by this suite:
    // Lab B's floor of 50 and Lab C's unapproved digest are in the committed, officer-signed packs
    // and policy sets, and both Cedar engines are the real ones (SUP-1282).
    expect(
      laboratoryOutcomes().map((span) => [
        span.attributes['peer.hostname'],
        span.attributes.outcome,
        span.attributes.stage,
      ]),
    ).toEqual([
      [labA.hostname, 'ADMITTED', 'boundary.admitted'],
      [labB.hostname, 'DECLINED', 'boundary.counter-proposal'],
      [labC.hostname, 'BLOCKED', 'attestation.digest'],
    ]);
  });

  it('asks every laboratory before the first round crosses, so the three outcomes stand together', () => {
    // The order the storyboard films and the order the board derives its act from: handshakes, then
    // the exchange, then the result (SUP-1277). The run used to start inside the peer loop, after
    // the first ADMITTED laboratory and before the next was asked — which put a run in flight while
    // two of the three outcomes did not exist yet, and moved the Clinic's screen off the scene the
    // recording is built around. Asserted on the receipt order, because that is the order the
    // session document and the board are projections of.
    const index = (predicate: (span: RecordedSpan) => boolean) => clinic.receipts.spans.findIndex(predicate);
    const lastOutcome = clinic.receipts.spans.reduce(
      (latest, span, at) =>
        span.name === SPAN.handshakeOutcome &&
        span.attributes.side === 'requester' &&
        [labA.hostname, labB.hostname, labC.hostname].includes(String(span.attributes['peer.hostname']))
          ? at
          : latest,
      -1,
    );
    const firstRound = index(
      (span) => span.name === SPAN.egressMessage && span.attributes['message.schema'] === 'PsiRound',
    );

    expect(lastOutcome).toBeGreaterThanOrEqual(0);
    expect(firstRound).toBeGreaterThanOrEqual(0);
    expect(lastOutcome).toBeLessThan(firstRound);
    // And the laboratory leg's own first message is after them too: nothing of the data leg starts
    // while a laboratory is still unasked.
    const firstLabRequest = index(
      (span) => span.name === SPAN.egressMessage && span.attributes['message.schema'] === 'LabRequest',
    );
    expect(lastOutcome).toBeLessThan(firstLabRequest);
  });

  it('gives each of the three outcomes its reason, which is what a reader checks', () => {
    const reasons = new Map(
      laboratoryOutcomes().map((span) => [String(span.attributes['peer.hostname']), String(span.attributes.reason)]),
    );
    // Lab B: no matching permit at k = 10, then the Clinic's own passport ceiling forbade the
    // counter-proposal it was offered. Lab C: valid, fresh, hardware-bound evidence for a digest
    // the Clinic's officer has not approved.
    expect(reasons.get(labB.hostname)).not.toBe('');
    expect(reasons.get(labC.hostname)).toContain('digest.not-approved');
    // One proposal to all three, so Lab A and Lab C name the same exchange — three boundaries
    // answering one question, not three different questions. Lab B's outcome names the *raised*
    // request instead, because it was reached after its counter-proposal was applied, which is the
    // exchange the Clinic's passport ceiling refused.
    const hashOf = (hostname: string) =>
      laboratoryOutcomes().find((span) => span.attributes['peer.hostname'] === hostname)?.attributes['exchange.hash'];
    expect(hashOf(labC.hostname)).toBe(hashOf(labA.hostname));
    expect(hashOf(labB.hostname)).not.toBe(hashOf(labA.hostname));
  });

  it('sends the cohort to the one laboratory that admitted it, and to no other', () => {
    // Lab B's gate did forward the handshake to its node — that is how its own engine decided —
    // and neither Lab B nor Lab C was ever sent an A2A message. Lab C saw no handshake at all.
    expect(labA.nodeRequests).toContain('/internal/a2a');
    expect(labB.nodeRequests).toContain('/internal/exchange');
    expect(labB.nodeRequests).not.toContain('/internal/a2a');
    expect(labC.nodeRequests.filter((path) => path !== '/internal/identity')).toEqual([]);
  });

  /**
   * The data leg's one credential, in the arc the driver actually drove.
   *
   * The `LabRequest` carries the chain its responder admitted, which the Clinic reads back out of
   * the handshake by exchange **and peer**. The exchange cannot be the whole key here: one
   * proposal went to all three laboratories, so all three handshakes of the pass name one hash,
   * and the Clinic used to keep a single entry under it — the last peer's. Lab A was then handed
   * the passport addressed to Lab B's workload, on a message Lab A admitted no chain for
   * (SUP-1399).
   */
  it('holds, for the laboratory the leg went to, the passport that laboratory itself admitted', () => {
    const hashOf = (hostname: string) =>
      String(
        laboratoryOutcomes().find((span) => span.attributes['peer.hostname'] === hostname)?.attributes[
          'exchange.hash'
        ] ?? '',
      );
    const hash = hashOf(labA.hostname);

    const leaf = clinic.handshake.presentedChain(hash, labA.hostname)?.at(-1);
    expect(leaf).toBeDefined();
    // Addressed to the workload the Clinic attested, and it is the very link Lab A verified when
    // it was presented with the chain — the two sides name one token.
    expect(String(decodeJwt(leaf ?? '').aud)).toBe(labA.svid);
    expect(decodeJwt(leaf ?? '').jti).toBe(labA.receipts.named(SPAN.passportVerify).at(-1)?.attributes['token.jti']);

    // Lab B's first round was put under the same hash and its entry is a second, different token,
    // addressed to Lab B. Lab C was blocked at its digest, so nothing was issued for it at all.
    const labBLeaf = clinic.handshake.presentedChain(hash, labB.hostname)?.at(-1);
    expect(labBLeaf).toBeDefined();
    expect(labBLeaf).not.toBe(leaf);
    expect(String(decodeJwt(labBLeaf ?? '').aud)).toBe(labB.svid);
    expect(clinic.handshake.presentedChain(hash, labC.hostname)).toBeUndefined();
  });

  /**
   * And the other end of that credential: the laboratory holds the chain it admitted with the
   * agreement, so the `LabRequest` that opened the leg was compared against it rather than taken
   * on its own word (SUP-1401).
   *
   * In the committed arc the two agree, which is the point — this is the arc the comparison must
   * not refuse. What it proves against real tokens is that the chain the requester presented and
   * the chain the responder recorded are one document, so the comparison the unit cases make in
   * both directions (`psi-session.service.spec.ts`) is made here over the real thing.
   */
  it('holds, on the laboratory, the very chain the Clinic presented to it, and refuses nothing', () => {
    const hash = String(
      laboratoryOutcomes().find((span) => span.attributes['peer.hostname'] === labA.hostname)?.attributes[
        'exchange.hash'
      ] ?? '',
    );
    const agreement = labA.admittedExchanges.live().find((entry) => entry.exchangeHash === hexDigest(hash));

    expect(agreement?.passportChain).toEqual(clinic.handshake.presentedChain(hash, labA.hostname));
    expect(agreement?.passportChain?.length).toBeGreaterThan(0);

    // Nothing on the live leg was refused for its chain: the only `passport.verify` receipts Lab A
    // wrote are the handshake's, and none of them says the chain was not the admitted one.
    const reasons = labA.receipts.named(SPAN.passportVerify).map((span) => span.attributes['passport.reason']);
    expect(reasons).not.toContain('passport.chain-not-admitted');
  });

  it('computes the intersection the corpus was generated to contain', () => {
    const run = clinic.receipts.named(SPAN.psiRun).at(-1);
    expect(run?.attributes['psi.side']).toBe('client');
    expect(run?.attributes['psi.protocol']).toBe('ecdh-psi-p256');
    expect(run?.attributes['psi.library_version']).toBe('2.0.6');
    // 31 of Lab A's 900, and the receipt says the decade of the Clinic's own set and not its size.
    expect(run?.attributes['psi.input_size_self_bucket']).toBe('11-100');
    expect(run?.attributes['psi.result_hash']).toMatch(/^[a-f0-9]{64}$/);
  });

  it('leaves the laboratory with a receipt and no result, because the protocol gives it none', () => {
    const run = labA.receipts.named(SPAN.psiRun).at(-1);
    expect(run?.attributes['psi.side']).toBe('server');
    expect(run?.attributes['psi.result_hash']).toBe('');
    // 900 identifiers, reported as its decade.
    expect(run?.attributes['psi.input_size_self_bucket']).toBe('101-1000');
  });

  it('puts the lab request and both rounds through the egress gateway', () => {
    const schemasOut = (peer: Peer) =>
      peer.receipts
        .named(SPAN.egressMessage)
        .filter((span) => span.attributes['egress.decision'] === 'allow')
        .map((span) => span.attributes['message.schema']);

    // The Clinic opened the laboratory leg and blinded its set; Lab A answered with round 2.
    expect(schemasOut(clinic)).toEqual(expect.arrayContaining(['LabRequest', 'PsiRound', 'CohortResult']));
    expect(schemasOut(labA)).toEqual(['PsiRound']);
    // The two that did not admit the exchange sent nothing through their gateways: the handshake
    // is the gate's path, not the egress gateway's.
    expect(schemasOut(labB)).toEqual([]);
    expect(schemasOut(labC)).toEqual([]);
  });

  it('answers the exchange once, however many laboratories were asked', () => {
    // One `LabRequest` and one `CohortResult`: the data leg goes to the first laboratory that is
    // ADMITTED and completes a run, and the exchange is answered once (SUP-1282).
    const sent = (schema: string) =>
      clinic.receipts
        .named(SPAN.egressMessage)
        .filter(
          (span) => span.attributes['egress.decision'] === 'allow' && span.attributes['message.schema'] === schema,
        );
    expect(sent('LabRequest')).toHaveLength(1);
    expect(sent('CohortResult')).toHaveLength(1);
    expect(clinic.receipts.named(SPAN.psiRun)).toHaveLength(1);
  });

  it('reports the intersection to Pharma as a range the gateway produced', () => {
    // The result arrives on a session the Clinic opened, so it carries that exchange's hash and
    // not the one Pharma asked under; there is one verdict, and it is this run's.
    const [verdict, ...rest] = pharma.sessionState.verdicts;
    expect(rest).toEqual([]);
    // 31 with k = 10 and width = 20, bucketed by the gateway and never by the node.
    expect(verdict?.cohortSize).toEqual({ low: 20, high: 40, width: 20 });
    expect(verdict?.verdict).toBe('feasible');
    expect(LAB_A_SHARED_WITH_CLINIC).toBeGreaterThanOrEqual(20);
    expect(LAB_A_SHARED_WITH_CLINIC).toBeLessThan(40);
  });

  it('serves the sponsor its own session document, with the bucketed range on it', () => {
    // The sponsor has nothing inside its perimeter — it reads no notes, calls no model and runs no
    // round — and it does hold the verdict it reached. That pair made `nodeSessionSchema` refuse
    // the document and `GET /internal/session` answer 500, which the board rendered as
    // `Node unreachable` (SUP-1283); it only happens once a laboratory has completed a run, which
    // is why it arrived with this issue's own merge rather than with the schema's.
    const document = pharma.node.get(SessionViewService).session();
    expect(document.perimeter?.inside).toEqual([]);
    // 31 shared identifiers with k = 10 and width = 20, as the gateway bucketed it. This is the
    // number no public document carries and the node's own screen may: `psi.run` records its hash
    // and the result that crossed carries the bucket (architecture 5.4).
    expect(document.perimeter?.feasibility).toMatchObject({
      studyId: 'sp-demo-01',
      verdict: 'feasible',
      cohortSize: { low: 20, high: 40, width: 20 },
    });
  });

  it('serves the three outcomes side by side in the session document the dashboard reads', () => {
    // `GET /internal/session`, composed from this node's own receipts. The dashboard's handshake
    // panel is these three cards (SUP-1249), so the storyboard's frame is one poll of one node
    // rather than three handshakes driven by hand.
    const handshakes = clinic.sessionView.session().handshakes.filter((entry) => entry.direction === 'outbound');
    const laboratories = handshakes.filter((entry) =>
      [labA.hostname, labB.hostname, labC.hostname].includes(entry.peerHostname),
    );
    expect(laboratories.map((entry) => [entry.peerHostname, entry.outcome])).toEqual([
      [labA.hostname, 'ADMITTED'],
      [labB.hostname, 'DECLINED'],
      [labC.hostname, 'BLOCKED'],
    ]);
    // The counter-proposal Lab B offered and the Clinic refused, which is the panel's one line
    // about that outcome.
    expect(laboratories.find((entry) => entry.peerHostname === labB.hostname)?.counterProposal).toMatchObject({
      field: 'minSampleSize',
    });
  });

  it('serves the whole arc as a receipt stream, with the messages that crossed and nothing else', () => {
    // What the Session Room animates (SUP-1313). Over a run that actually happened,
    // because the two things it has to get right are only visible here: that the
    // stream is the receipts — every entry a span this node wrote — and that a
    // message appears in it exactly when the gateway let it out.
    const stream = clinic.node.get(SessionViewService).receiptStream();

    // Ordered, and ordered the same way twice: the rail re-reads it every poll.
    const order = stream.receipts.map((receipt) => receipt.spanId);
    expect(
      clinic.node
        .get(SessionViewService)
        .receiptStream()
        .receipts.map((entry) => entry.spanId),
    ).toEqual(order);
    expect(new Set(order).size).toBe(order.length);

    // Every receipt this node wrote is in it, and nothing else is.
    expect(stream.receipts).toHaveLength(clinic.receipts.spans.length);

    // The three outcomes, each named with the peer as the signed pack names it.
    const outcomes = stream.receipts.filter((receipt) => receipt.name === SPAN.handshakeOutcome);
    expect(outcomes.map((receipt) => [receipt.peer, receipt.outcome])).toEqual(
      expect.arrayContaining([
        ['Lab A', 'ADMITTED'],
        ['Lab B', 'DECLINED'],
        ['Lab C', 'BLOCKED'],
      ]),
    );

    // The messages, in the order they left this perimeter: the laboratory leg, the
    // Clinic's own blinded round, and the answer. Round 2 is Lab A's receipt and is
    // on Lab A's stream — a node's stream is its own receipts and nobody else's.
    expect(
      stream.receipts
        .filter((receipt) => receipt.name === SPAN.egressMessage && receipt.schema !== undefined)
        .map((receipt) => [receipt.schema, receipt.direction]),
    ).toEqual([
      ['LabRequest', 'out'],
      ['PsiRound', 'out'],
      ['CohortResult', 'out'],
    ]);
    expect(
      labA.node
        .get(SessionViewService)
        .receiptStream()
        .receipts.filter((receipt) => receipt.schema !== undefined)
        .map((receipt) => receipt.schema),
    ).toEqual(['PsiRound']);

    // And not one sentence anywhere in it. The glossary is the frontend's.
    for (const receipt of stream.receipts) {
      expect(receipt).not.toHaveProperty('text');
    }
  });

  it('reports the session as one row: what it produced, apart from how its handshakes went', () => {
    // The page a person lands on. A session with three laboratories has three
    // outcomes and one result, so `end` is the session's own end state and the
    // decisions are counts beside it (CTO, 2026-12-29).
    const session = clinic.node.get(SessionViewService).sessions().sessions.at(0);

    expect(session?.end).toBe('range');
    // Three admitted: the exchange Pharma opened, the session the Clinic opened
    // back to carry the answer, and the laboratory leg. Every handshake decision of
    // this session, in both directions — which is what the column counts.
    expect(session?.outcomes).toEqual({ admitted: 3, declined: 1, blocked: 1 });
    // Pharma asked and three laboratories answered: every organization a handshake
    // of this session reached, in pack order, and none it did not.
    expect(session?.participants).toEqual(['Clinic', 'Pharma', 'Lab A', 'Lab B', 'Lab C']);
    // The window the row reports: when the session started and when it reached its
    // end, both read off receipts rather than timed. `endedAt` is the `at` of the
    // receipt that carried the result out, so it is the Clinic's own last crossing.
    const released = clinic.node
      .get(SessionViewService)
      .receiptStream()
      .receipts.filter((receipt) => receipt.schema === 'CohortResult')
      .at(-1);
    expect(session?.endedAt).toBe(released?.at);
    expect(Date.parse(session?.endedAt ?? '')).toBeGreaterThanOrEqual(Date.parse(session?.startedAt ?? ''));

    // The sponsor received that same result, and times the arrival of nothing: a
    // receipt is written when something leaves. Its row says the session produced a
    // range and leaves the end of the window absent rather than inventing one.
    const [sponsor] = pharma.node.get(SessionViewService).sessions().sessions;
    expect(sponsor?.end).toBe('range');
    expect(sponsor).not.toHaveProperty('endedAt');
  });

  it('serves the Clinic the answer it released and the count it is allowed to hold', () => {
    // The two things the filmed board shows at the end of the arc, from the node that produced
    // them (SUP-1284). Neither is in the public document: the bucket is a statement between the
    // two organizations that agreed the exchange, and the count is what the gateway bounded.
    const document = clinic.node.get(SessionViewService).session();

    expect(document.perimeter?.cohortResult).toMatchObject({
      direction: 'out',
      // 31 with k = 10 and width = 20, copied out of the message the gateway produced. The node
      // does not round it: a second place that bounded it could disagree with the receipt.
      cohortSize: { kind: 'range', low: 20, high: 40, width: 20 },
    });
    expect(document.perimeter?.cohortResult?.provenance.psiResultHash).toBe(
      clinic.receipts.named(SPAN.psiRun).at(-1)?.attributes['psi.result_hash'],
    );
    // The cardinality the intersection returned, which `psi.run` records the hash of and no status
    // page carries. The panel said `Not started` over two completed rounds because nothing wrote it.
    expect(document.perimeter?.psiMatches).toBe(LAB_A_SHARED_WITH_CLINIC);
    expect(clinic.node.get(SessionViewService).publicStatus()).not.toHaveProperty('perimeter');
  });

  it('serves the requester the same bucket, from the message it received', () => {
    const document = pharma.node.get(SessionViewService).session();

    expect(document.perimeter?.cohortResult).toMatchObject({
      direction: 'in',
      cohortSize: { kind: 'range', low: 20, high: 40, width: 20 },
    });
  });

  it('leaves the laboratory with an exchange to show and no result to show', () => {
    // Its own half of the run reaches its own screen — protocol, library, both rounds, its own
    // size bucket — and the result does not, because the protocol gave it none.
    const document = labA.node.get(SessionViewService).session();

    expect(document.psi).toMatchObject({
      status: 'done',
      side: 'server',
      protocol: 'ecdh-psi-p256',
      libraryVersion: '2.0.6',
      rounds: { completed: 2, total: 2 },
      selfSizeBucket: '101-1000',
    });
    // `psi.result_hash` is present and empty on the span — the bundle tells a reader this side
    // holds no result rather than leaving a key out — and an empty hash is no hash, so the
    // document omits it and the panel renders the absence.
    expect(document.psi?.resultHash).toBeUndefined();
    expect(document.perimeter?.psiMatches).toBeUndefined();
    expect(document.perimeter?.cohortResult).toBeUndefined();
  });

  it('keeps no cohort identifiers once the run is over', () => {
    // They are derived from the Clinic's own record references — the one thing in this run that
    // names patients — and only the PSI party ever needed them. Forgotten whatever the outcome
    // was, not only on the path that reported a result.
    expect(clinic.node.get(ClinicAgentService).cohortIdentifiers(exchangeHash)).toBeUndefined();
  });

  it('points a reader at both steps the number came out of', () => {
    const sent = clinic.receipts
      .named(SPAN.egressMessage)
      .filter((span) => span.attributes['message.schema'] === 'CohortResult')
      .at(-1);
    const psiRun = clinic.receipts.named(SPAN.psiRun).at(-1);
    // ADR-006 verify steps 7 and 8: a `CohortResult` crossed, and the run whose hash its provenance
    // names is the one this node recorded.
    expect(sent?.attributes['egress.decision']).toBe('allow');
    expect(sent?.attributes['egress.suppressed']).toBe(false);
    expect(psiRun?.attributes['psi.result_hash']).toMatch(/^[a-f0-9]{64}$/);
  });
});
