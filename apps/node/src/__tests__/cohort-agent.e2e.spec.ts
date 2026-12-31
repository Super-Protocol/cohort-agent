import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { type CohortCriteria, nodeSessionSchema, publicNodeStatusSchema } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import { GatedModel } from '../agent/__tests__/gated-model.js';
import { CLINIC_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import type { CohortAssessment } from '../agent/contracts.js';
import { admittedSessionOf } from '../egress/admitted-session.js';
import { cohortHandleFor } from '../egress/cohort-handle.js';
import { SESSION_HEADER } from '../egress/session-header.js';
import { Cohort, hostnameOf, type Peer } from '../testing/cohort.js';
import type { RecordingReceipts } from '../testing/recording-receipts.js';

/**
 * Pharma asks, the Clinic reads its own notes, and the Clinic decides a laboratory is needed — end
 * to end, over the real gate, the real pinned channel, both Cedar engines, the real MCP server and
 * the real egress gateway.
 *
 * The opening act is the node's own (`CohortDriverService`, SUP-1269 decision): on `cohort-dev`
 * nothing outside a Pod can reach `/internal/*`, so the only thing that can begin the first act is
 * a decision the node makes itself. This suite drives it the way a deployment does, with
 * `autostartDriver` off so that the promise is the suite's to hold.
 *
 * The one stand-in is the model, because a test cannot predict a language model's prose.
 * Everything the agent does *with* a completion — validating it against the vocabulary, counting,
 * deciding, refusing — is the real code, and the live endpoint is covered by
 * `agent/__tests__/router-model.spec.ts`.
 */
describe('Pharma → Clinic → "a laboratory is needed"', () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;
  let model: GatedModel;
  let exchangeHash: string;
  let assessment: CohortAssessment;
  /** The acknowledgement, and whether the agent had finished when it arrived. */
  let acknowledgement: unknown;
  let heldWhenAcknowledged: number;

  beforeAll(async () => {
    model = new GatedModel(new DeterministicModel());
    cohort = await Cohort.start(['pharma', 'clinic'], {
      datasets: { clinic: CLINIC_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: model },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');

    // The opening act: wait for the pair to serve, attest the peer, evaluate our own proposal,
    // handshake, and send the criteria through the egress gateway. Nothing of the question crosses
    // before ADMITTED — the hello carries the hash of the exchange request and not its body.
    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
    acknowledgement = outcome?.response;
    // Still shut: the acknowledgement came back while the agent was waiting on its first
    // completion, which is the whole point of answering off the request.
    heldWhenAcknowledged = model.held;

    exchangeHash = hexDigest(outcome?.decision?.exchangeHash ?? '');
    model.release();
    await clinic.sessionState.quiet();
    const recorded = clinic.sessionState.assessment(exchangeHash);
    expect(recorded).not.toBeNull();
    assessment = recorded as CohortAssessment;
  }, 120_000);

  afterAll(async () => {
    model.release();
    await cohort.stop();
  });

  it('is the node itself that starts the session', () => {
    const outcome = pharma.receipts.named(SPAN.handshakeOutcome).at(-1);
    expect(outcome?.attributes.outcome).toBe('ADMITTED');
    // The driver reached the handshake in process; on a deployment the same path is
    // `POST /internal/handshake/initiate`, which only this Pod can reach.
    expect(clinic.nodeRequests).toContain('/internal/exchange');
  });

  /**
   * Item 2 of the CTO's review, as the property rather than as a timing: the caller is answered
   * while the agent is still waiting on its first completion. Against the live Router the run is
   * thirteen completions and the channel's headers timeout is 15 s, so an acknowledgement that
   * waited for it would have failed on the stand after the allow receipt was already written.
   */
  it('acknowledges before the agent has read anything', () => {
    expect(acknowledgement).toMatchObject({ accepted: true, schema: 'CohortCriteria' });
    expect(heldWhenAcknowledged).toBeGreaterThan(0);
  });

  it('reads the Clinic’s own notes inside the Clinic’s perimeter', () => {
    expect(assessment.datasetId).toBe('clinic-records');
    expect(assessment.notesConsidered).toBe(120);
    expect(assessment.notesRead).toBe(120);
    expect(assessment.truncated).toBe(false);
  });

  it('answers the recorded criteria with the cohort the corpus holds', () => {
    expect(assessment.matchingCount).toBe(47);
  });

  it('decides a laboratory is needed, and says which attribute class for', () => {
    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.labRequest).toEqual({ attributeClass: 'biomarker.x.presence' });
    expect(clinic.sessionState.conclusionLine(exchangeHash)).toBe(
      'biomarker.x.presence is not recorded in these notes; a laboratory is needed',
    );
  });

  /**
   * The one `GET /internal/session`, carrying both halves: #16's document from the receipts and
   * this issue's assessment from the node's own session state (CTO, 2026-12-27). The exact count
   * is in it, because the perimeter is where a count may be — the public status the gate serves
   * carries none of this.
   */
  it('serves the assessment and the conclusion on the node’s own session document', async () => {
    const response = await fetch(`${clinic.nodeOrigin}/internal/session`);
    expect(response.ok).toBe(true);
    const document = nodeSessionSchema.parse(await response.json());

    expect(document.perimeter?.assessment).toMatchObject({
      datasetId: 'clinic-records',
      decision: 'needs-lab',
      notesConsidered: 120,
      notesRead: 120,
      truncated: false,
      matchingCount: 47,
      missingAttributeClasses: ['biomarker.x.presence'],
      labRequest: { attributeClass: 'biomarker.x.presence' },
    });
    expect(document.perimeter?.agentConclusion).toBe(
      'biomarker.x.presence is not recorded in these notes; a laboratory is needed',
    );
    // The notes the agent read, which no span counts.
    expect(document.perimeter?.inside).toContainEqual({ kind: 'note', label: 'Clinical notes read', count: 120 });
  });

  /**
   * And none of it on the document a gate publishes: the count, the conclusion and the dataset's
   * size are the inside of the perimeter, and the public status is the reduced document
   * (`publicNodeStatusSchema`).
   */
  it('publishes none of the perimeter on the status a gate serves', async () => {
    const response = await fetch(`${clinic.gateOrigin}/public/status`);
    expect(response.ok).toBe(true);
    const published = JSON.stringify(publicNodeStatusSchema.parse(await response.json()));

    expect(published).not.toContain('perimeter');
    expect(published).not.toContain('assessment');
    expect(published).not.toContain('biomarker.x.presence is not recorded');
    const numbers: number[] = [];
    JSON.parse(published, (_key, value) => {
      if (typeof value === 'number') numbers.push(value);
      return value as unknown;
    });
    expect(numbers).not.toContain(47);
  });

  it('writes the agent’s steps as receipts on the Clinic’s side', () => {
    const receipts = clinic.receipts as RecordingReceipts;
    expect(receipts.named(SPAN.agentPlan)).toHaveLength(1);
    expect(receipts.named(SPAN.agentToolCall).length).toBeGreaterThan(120);
    expect(receipts.named(SPAN.agentModelCall).length).toBeGreaterThan(0);
    expect(receipts.named(SPAN.agentConclusion)[0]?.attributes['agent.decision']).toBe('needs-lab');
  });

  it('records the message that crossed on Pharma’s side', () => {
    const span = (pharma.receipts as RecordingReceipts).named(SPAN.egressMessage).at(-1);
    expect(span?.attributes['message.schema']).toBe('CohortCriteria');
    expect(span?.attributes['egress.decision']).toBe('allow');
  });

  /**
   * Nothing of the inside crossed. The Clinic's receipts are what a session bundle is built from,
   * and the storyboard's claim is that a note is not in it — so the claim is checked over the
   * bundle's own contents rather than asserted about the design.
   */
  it('puts no note, and nothing from one, on either side of the boundary', () => {
    const bundle = JSON.stringify([
      (clinic.receipts as RecordingReceipts).spans,
      (pharma.receipts as RecordingReceipts).spans,
    ]);
    for (const fragment of ['DISCHARGE SUMMARY', 'carcinoma', 'ECOG', 'CLN-0', 'Histology']) {
      expect(bundle).not.toContain(fragment);
    }
  });

  /**
   * Item 3: an exchange hash names a proposal, not a peer. Without the binding any admitted peer
   * could send criteria for an exchange this node's Cedar engine never permitted and drive 120
   * reads and a model call on each of them — the egress rules would still refuse the result, but by
   * then the reading and the model calls have happened.
   */
  describe('criteria are bound to what the Clinic admitted', () => {
    const forged = (overrides: Partial<CohortCriteria>): unknown => ({
      kind: 'message',
      messageId: 'forged',
      role: 'agent',
      parts: [
        {
          kind: 'data',
          data: {
            messageType: 'CohortCriteria',
            exchangeHash,
            purpose: 'cohort-feasibility',
            outputKind: 'range',
            attributeClasses: ['dx.c50'],
            criteria: [{ id: 'dx.primary', op: 'eq', value: 'c50' }],
            ...overrides,
          },
        },
      ],
    });

    const post = async (sessionId: string, envelope: unknown): Promise<unknown> => {
      const response = await fetch(`${clinic.gateOrigin}/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionId },
        body: JSON.stringify(envelope),
      });
      return await response.json();
    };

    it('refuses an exchange this node has no agreement for, and reads nothing', async () => {
      const sessionId = clinic.sessions.live()[0]?.id ?? '';
      const before = (clinic.receipts as RecordingReceipts).named(SPAN.agentToolCall).length;

      await expect(post(sessionId, forged({ exchangeHash: 'f'.repeat(64) }))).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });

      await clinic.sessionState.quiet();
      expect((clinic.receipts as RecordingReceipts).named(SPAN.agentToolCall).length).toBe(before);
    });

    /**
     * A caller that handshakes again has **one** current agreement, not two: the second admission
     * replaces the first, and the exchange then binds to whichever session next uses it. So the
     * newest session works and the one it replaced does not — which is the behaviour, and the
     * reason the store overwrites rather than accumulating.
     *
     * What this does *not* claim is protection against a forged session id: the gate refuses one
     * it never issued before the node sees it. What the binding bounds is an agreement being
     * driven from two of a caller's own sessions at once, and that is asserted at the store in
     * `inbound-handshake.service.spec.ts`, where both ids can be held.
     */
    it('gives a caller that handshakes again one current agreement, not two', async () => {
      const before = clinic.sessions.live().length;
      const again = await pharma.driver.open('clinic');
      expect(again.decision?.outcome).toBe('ADMITTED');
      const sessions = clinic.sessions.live();
      expect(sessions.length).toBe(before + 1);

      const newest = sessions.at(-1)?.id ?? '';
      const replaced = sessions[0]?.id ?? '';
      expect(newest).not.toBe(replaced);

      // The newest session binds the re-admitted agreement.
      await expect(post(newest, forged({ exchangeHash }))).resolves.toMatchObject({ accepted: true });
      await clinic.sessionState.quiet();
      // And the one it replaced is no longer a way into it.
      await expect(post(replaced, forged({ exchangeHash }))).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });
    });

    it('refuses criteria that arrive with no session the gate issued', async () => {
      await expect(post('', forged({}))).resolves.toMatchObject({
        outcome: 'BLOCKED',
      });
    });

    it('refuses a payload that does not validate, before any agent sees it', async () => {
      const sessionId = clinic.sessions.live()[0]?.id ?? '';
      await expect(post(sessionId, forged({ criteria: [] }))).resolves.toMatchObject({
        accepted: false,
        reason: 'schema-validation',
      });
    });

    /**
     * A `LabRequest` as the gate would relay it, built from whatever the Clinic actually admitted
     * for this exchange: the chain the caller presented at prove time and an attribute class
     * inside the admitted scope. A case that wants the role statement has to get past the binding
     * checks to reach it, and since SUP-1409 the two answers are no longer interchangeable.
     */
    const labRequest = (overrides: Record<string, unknown> = {}): unknown => {
      const agreement = clinic.admittedExchanges.live().find((entry) => entry.exchangeHash === exchangeHash);
      expect(agreement).toBeDefined();
      return {
        kind: 'message',
        messageId: 'lab-request',
        role: 'agent',
        parts: [
          {
            kind: 'data',
            data: {
              messageType: 'LabRequest',
              exchangeHash,
              cohortHandle: cohortHandleFor(exchangeHash),
              attributeClass: agreement?.proposal.attributeClasses[0],
              psi: {
                protocol: 'ecdh-psi-p256',
                dataStructure: 'raw',
                revealIntersection: false,
                outputKind: 'psi-cardinality',
              },
              passportChain: agreement?.passportChain,
              ...overrides,
            },
          },
        ],
      };
    };

    /** The gate session the agreement is bound to, which is the one its last message used. */
    const boundSession = (): string =>
      clinic.admittedExchanges.live().find((entry) => entry.exchangeHash === exchangeHash)?.sessionId ?? '';

    /**
     * SUP-1409: a `LabRequest` the Clinic can hold to no agreement of its own is answered with
     * that fact, not with the role. Until this issue every refusal on this path but a declined
     * `RunPsi` was `not-accepted-by-this-role`, so a node refusing for a binding reason told the
     * caller it was the wrong kind of organization — a different claim, and a false one.
     */
    it('refuses a LabRequest that matches no agreement of this node by the fact, not the role', async () => {
      await expect(post(boundSession(), labRequest({ exchangeHash: 'f'.repeat(64) }))).resolves.toMatchObject({
        accepted: false,
        reason: 'not-admitted',
      });
    });

    /**
     * And the role statement is what is left for the message that *is* held to an agreement: the
     * Clinic's dataset is notes, so there is no identifier set here to intersect. A Clinic that
     * received a lab request is a misconfigured pack rather than an attack, and the caller it is
     * said to already holds the agreement the answer is about.
     */
    it('refuses a schema this role does not answer, once the message is bound to an agreement', async () => {
      await expect(post(boundSession(), labRequest())).resolves.toMatchObject({
        accepted: false,
        reason: 'not-accepted-by-this-role',
      });
    });
  });

  /**
   * The guardrail SUP-1248 asks for, stated as a property of the gateway rather than of the
   * agent: even if a later step tried to put the agent's reasoning on the boundary, the gateway
   * refuses it. "The reasoning never reaches the gateway" is only worth as much as what the
   * gateway does when something does.
   */
  describe('the agent’s reasoning cannot leave the perimeter', () => {
    const REASONING =
      'Reviewing the discharge summaries, 47 patients match the criteria, but none of the notes ' +
      'report biomarker X, so a laboratory will have to supply it.';

    const session = () =>
      admittedSessionOf({
        decision: {
          outcome: 'ADMITTED',
          stage: 'boundary.admitted',
          reason: 'permitted',
          exchangeHash: `sha256/${'A'.repeat(43)}`,
          sessionId: 's',
        },
        proposal: {
          outputKind: 'psi-cardinality',
          minSampleSize: 10,
          roundingWidth: 20,
          attributeClasses: ['biomarker.x.presence'],
          rawRecords: false,
          freeText: false,
          purpose: 'cohort-feasibility',
        },
        peerSpiffeId: `spiffe://${hostnameOf('lab-a')}/cohort-agent/node/45ef61b52212`,
        cohortHandle: 'b'.repeat(32),
        policyHash: `sha256/${'C'.repeat(43)}`,
      });

    const labRequest = (overrides: Record<string, unknown>) => {
      const admitted = session();
      return {
        request: {
          schema: 'LabRequest' as const,
          envelope: {
            kind: 'message',
            messageId: 'lab-request',
            role: 'agent',
            parts: [
              {
                kind: 'data',
                data: {
                  messageType: 'LabRequest',
                  exchangeHash: admitted.exchangeHash,
                  cohortHandle: admitted.cohortHandle,
                  attributeClass: 'biomarker.x.presence',
                  psi: {
                    protocol: 'ecdh-psi-p256',
                    dataStructure: 'raw',
                    revealIntersection: false,
                    outputKind: 'psi-cardinality',
                  },
                  passportChain: ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'],
                  ...overrides,
                },
              },
            ],
          },
          session: admitted,
        },
      };
    };

    it('refuses prose in a typed field', async () => {
      // The decision's own words where the attribute class belongs.
      const result = await clinic.egress.evaluate(labRequest({ attributeClass: REASONING }));
      expect(result.decision).toBe('reject');
      if (result.decision !== 'reject') return;
      expect(['schema-validation', 'string-discipline']).toContain(result.rule);
      // Not even the diagnostics carry it: a rejected value travels as its shape.
      expect(result.reason).not.toContain('biomarker X');
    });

    it('refuses a field the schemas do not have', async () => {
      const result = await clinic.egress.evaluate(labRequest({ reasoning: REASONING }));
      expect(result.decision).toBe('reject');
      if (result.decision !== 'reject') return;
      expect(result.rule).toBe('schema-validation');
    });

    it('refuses a payload that is not a data part at all', async () => {
      const result = await clinic.egress.evaluate({
        request: {
          schema: 'LabRequest',
          envelope: { kind: 'message', messageId: 'empty', role: 'agent', parts: [{ kind: 'text', text: REASONING }] },
          session: session(),
        },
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
