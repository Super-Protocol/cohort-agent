import { SPAN } from '@cohort-agent/receipts';
import { boundaryHash, type CohortCriteria } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import { CLINIC_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import type { CohortAssessment } from '../agent/contracts.js';
import { admittedSessionFrom } from '../egress/admitted-session.js';
import { CLINIC_PROPOSAL, Cohort, hostnameOf, type Peer } from './harness.js';
import type { RecordingReceipts } from './recording-receipts.js';

/**
 * Pharma asks, the Clinic reads its own notes, and the Clinic decides a laboratory
 * is needed — end to end, over the real gate, the real pinned channel, both Cedar
 * engines, the real MCP server and the real egress gateway.
 *
 * The one stand-in is the model (`DeterministicModel`), because a test cannot
 * predict a language model's prose. Everything the agent does *with* a completion
 * — validating it against the vocabulary, counting, deciding, refusing — is the
 * real code, and the live endpoint is covered by `agent/__tests__/router-model.spec.ts`.
 *
 * What this suite is for is the seam SUP-1248 adds: that a typed question crosses
 * one boundary, that the reading happens inside the other perimeter, and that the
 * agent's own prose cannot follow the answer out.
 */
describe('Pharma → Clinic → "a laboratory is needed"', () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;
  let criteria: CohortCriteria;
  let assessment: CohortAssessment;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic'], {
      datasets: { clinic: CLINIC_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');

    // 1. The handshake. Nothing of the question crosses before this is ADMITTED:
    //    the hello carries the hash of the exchange request and not its body.
    const decision = await pharma.handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    // 2. Pharma's typed question, through its own egress gateway.
    criteria = pharma.pharmaAgent.criteriaFor(boundaryHash(decision.exchangeHash));
    const result = await pharma.egress.send({
      peerHostname: hostnameOf('clinic'),
      gateSessionId: decision.sessionId ?? '',
      schema: 'CohortCriteria',
      payload: criteria,
      session: admittedSessionFrom({
        decision,
        proposal: { ...CLINIC_PROPOSAL },
        peerSpiffeId: `spiffe://${hostnameOf('clinic')}/cohort-agent/node/45ef61b52212`,
        policyHash: decision.policyHash ?? '',
      }),
    });

    expect(result.decision).toBe('allow');
    if (result.decision !== 'allow') throw new Error('the criteria did not pass Pharma’s own gateway');
    // The Clinic's gate relays its node's answer: the question was accepted and the
    // agent ran behind it.
    expect(result.response).toMatchObject({ accepted: true, schema: 'CohortCriteria' });

    const recorded = clinic.sessionState.assessment(criteria.exchangeHash);
    expect(recorded).not.toBeNull();
    assessment = recorded as CohortAssessment;
  }, 60_000);

  afterAll(async () => {
    await cohort.stop();
  });

  it('reads the Clinic’s own notes inside the Clinic’s perimeter', () => {
    expect(assessment.datasetId).toBe('clinic-records');
    expect(assessment.notesConsidered).toBe(120);
    expect(assessment.notesRead).toBe(120);
  });

  it('answers the recorded criteria with the cohort the corpus holds', () => {
    expect(assessment.matchingCount).toBe(47);
  });

  it('decides a laboratory is needed, and says which attribute class for', () => {
    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.labRequest).toEqual({ attributeClass: 'biomarker.x.presence' });
    expect(clinic.sessionState.conclusionLine(criteria.exchangeHash)).toBe(
      'biomarker.x.presence is not recorded in these notes; a laboratory is needed',
    );
  });

  it('writes the agent’s steps as receipts on the Clinic’s side', () => {
    const receipts = clinic.receipts as RecordingReceipts;
    expect(receipts.named(SPAN.agentPlan)).toHaveLength(1);
    expect(receipts.named(SPAN.agentToolCall).length).toBeGreaterThan(120);
    expect(receipts.named(SPAN.agentModelCall).length).toBeGreaterThan(0);
    expect(receipts.named(SPAN.agentConclusion)[0]?.attributes['agent.decision']).toBe('needs-lab');
  });

  it('stores the message that crossed, and records it on Pharma’s side', async () => {
    const receipts = pharma.receipts as RecordingReceipts;
    const span = receipts.named(SPAN.egressMessage).at(-1);
    expect(span?.attributes['message.schema']).toBe('CohortCriteria');
    expect(span?.attributes['egress.decision']).toBe('allow');

    const hash = String(span?.attributes['message.hash']);
    expect(receipts.messages.get(hash)).toEqual(criteria);
  });

  /**
   * Nothing of the inside crossed. The Clinic's receipts and the message store are
   * what a session bundle is built from, and the storyboard's claim is that a note
   * is not in it — so the claim is checked over the bundle's own contents rather
   * than asserted about the design.
   */
  it('puts no note, and nothing from one, on either side of the boundary', () => {
    const clinicReceipts = clinic.receipts as RecordingReceipts;
    const bundle = JSON.stringify([
      clinicReceipts.spans,
      [...clinicReceipts.messages.values()],
      (pharma.receipts as RecordingReceipts).spans,
      [...(pharma.receipts as RecordingReceipts).messages.values()],
    ]);
    for (const fragment of ['DISCHARGE SUMMARY', 'carcinoma', 'ECOG', 'CLN-0', 'Histology']) {
      expect(bundle).not.toContain(fragment);
    }
  });

  /**
   * The guardrail SUP-1248 asks for, stated as a property of the gateway rather
   * than of the agent: even if a later step tried to put the agent's reasoning on
   * the boundary, the gateway refuses it. Three shapes are tried — prose in a
   * typed field, prose as a text part, and prose as a whole payload — because
   * "the reasoning never reaches the gateway" is only worth as much as what the
   * gateway does when something does.
   */
  describe('the agent’s reasoning cannot leave the perimeter', () => {
    const REASONING =
      'Reviewing the discharge summaries, 47 patients match the criteria, but none of the notes ' +
      'report biomarker X, so a laboratory will have to supply it.';

    const session = () =>
      admittedSessionFrom({
        decision: {
          outcome: 'ADMITTED',
          stage: 'boundary.admitted',
          reason: 'permitted',
          exchangeHash: `sha256/${'A'.repeat(43)}`,
          sessionId: 's',
        },
        proposal: { ...CLINIC_PROPOSAL },
        peerSpiffeId: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
        policyHash: `sha256/${'C'.repeat(43)}`,
        passportChain: ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'],
      });

    it('refuses prose in a typed field', async () => {
      const result = await clinic.egress.evaluate({
        schema: 'LabRequest',
        payload: {
          messageType: 'LabRequest',
          exchangeHash: boundaryHash(`sha256/${'A'.repeat(43)}`),
          cohortHandle: 'b'.repeat(32),
          // The decision's own words where the attribute class belongs.
          attributeClass: REASONING,
          psi: {
            protocol: 'ecdh-psi-p256',
            dataStructure: 'raw',
            revealIntersection: false,
            outputKind: 'psi-cardinality',
          },
          passportChain: ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'],
        },
        session: { ...session(), cohortHandle: 'b'.repeat(32) },
      });
      expect(result.decision).toBe('reject');
      if (result.decision !== 'reject') return;
      expect(['schema-validation', 'string-discipline']).toContain(result.rule);
      // Not even the diagnostics carry it: a rejected value travels as its shape.
      expect(result.reason).not.toContain('biomarker X');
    });

    it('refuses a field the schemas do not have', async () => {
      const result = await clinic.egress.evaluate({
        schema: 'LabRequest',
        payload: {
          messageType: 'LabRequest',
          exchangeHash: boundaryHash(`sha256/${'A'.repeat(43)}`),
          cohortHandle: 'b'.repeat(32),
          attributeClass: 'biomarker.x.presence',
          psi: {
            protocol: 'ecdh-psi-p256',
            dataStructure: 'raw',
            revealIntersection: false,
            outputKind: 'psi-cardinality',
          },
          passportChain: ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'],
          reasoning: REASONING,
        },
        session: { ...session(), cohortHandle: 'b'.repeat(32) },
      });
      expect(result.decision).toBe('reject');
      if (result.decision !== 'reject') return;
      expect(result.rule).toBe('schema-validation');
    });

    /** Anything that is not one data part is refused by the envelope rule itself. */
    it('refuses a payload that is not a data part at all', async () => {
      const result = await clinic.egress.evaluate({
        schema: 'LabRequest',
        payload: null,
        session: session(),
      });
      expect(result.decision).toBe('reject');
      if (result.decision !== 'reject') return;
      expect(result.rule).toBe('envelope-data-parts-only');
    });

    it('records every refusal as a receipt that names the rule and holds no prose', () => {
      const refusals = (clinic.receipts as RecordingReceipts)
        .named(SPAN.egressMessage)
        .filter((span) => span.attributes['egress.decision'] === 'reject');
      expect(refusals.length).toBeGreaterThanOrEqual(3);
      for (const refusal of refusals) {
        expect(refusal.attributes['egress.rule']).toBeDefined();
        // A refused message is not stored, so the hash names nothing.
        expect(refusal.attributes['message.hash']).toBe('');
        expect(JSON.stringify(refusal)).not.toContain('biomarker X');
      }
    });
  });
});
