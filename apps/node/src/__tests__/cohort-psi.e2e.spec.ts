import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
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

/**
 * The whole arc, end to end over three real nodes: Pharma asks, the Clinic reads its own notes and
 * finds that biomarker X is in none of them, a laboratory supplies that attribute class through a
 * private set intersection, and the cohort size reaches Pharma as a range (SUP-1246 acceptance).
 *
 * Nothing above the platform line is a fixture. Three real gate-and-node pairs with the committed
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
describe('Pharma → Clinic → Lab A: a cohort size out of an intersection', () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;
  let labA: Peer;
  let exchangeHash: string;
  let assessment: CohortAssessment;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a'], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');
    labA = cohort.peer('lab-a');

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
