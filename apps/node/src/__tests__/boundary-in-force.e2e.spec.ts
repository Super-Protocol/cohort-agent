import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import { CLINIC_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { Cohort, type Peer } from '../testing/cohort.js';
import { policySetWithout } from '../testing/policy-sets.js';

/**
 * Two organizations whose boundaries are **not** the same document, which is the
 * normal case and the one the egress rule of ADR-010 §4.2 must not break.
 *
 * The rule refuses a message on a session admitted under a boundary that has
 * since moved. "Since moved" means moved *here*: the hash an admitted session
 * carries is the meaning hash of the set **this** node evaluated it under, and on
 * a requester that comes from the evaluation it made of its own proposal before
 * the hello went out — never from the `policyHash` the peer's decision answered
 * with, which is the peer's.
 *
 * Getting that wrong fails closed and silently: every message any requester ever
 * sent to a peer with a different set would be refused as `boundary.changed`, and
 * the five committed sets are close enough that four of them hash alike, so the
 * suites would have gone on passing. Hence a set that deliberately differs — the
 * committed Pharma boundary with one policy taken out and re-signed — and an
 * assertion that the criteria still cross.
 */
describe("a requester whose boundary is not its peer's", () => {
  let cohort: Cohort;
  let pharma: Peer;
  let clinic: Peer;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic'], {
      // Re-signed with Pharma's own committed officer key, so the node loads it
      // through the same `verifyPolicySet` a committed set goes through: what
      // differs is the meaning of the policies and therefore the hash.
      policySets: { pharma: await policySetWithout({ organization: 'pharma', policyId: 'clinic-psi-run' }) },
      datasets: { clinic: CLINIC_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
    });
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  it('runs two different boundaries, which is what makes this case worth having', () => {
    expect(pharma.node.get(BoundaryService).policyHash).not.toBe(clinic.node.get(BoundaryService).policyHash);
  });

  it("still sends its criteria: the boundary in force is its own, not the peer's", async () => {
    const [outcome] = await pharma.driver.openingAct();

    expect(outcome?.decision?.outcome).toBe('ADMITTED');
    // The whole point: the message crossed. A gateway comparing this node's engine
    // with the *peer's* hash would have refused it as `boundary.changed`, and the
    // act would have stopped one step before this.
    expect(outcome?.stage).toBe('criteria-sent');

    // And the hash the session was built on is the one Pharma's **own** engine
    // evaluated this exchange under — read back from the handshake service, which
    // is what closes the window an apply between the evaluation and the session
    // would otherwise leave open (ADR-010 §4.2).
    const exchangeHash = outcome?.decision?.exchangeHash ?? '';
    const own = pharma.handshake.requesterPolicyHash(exchangeHash, clinic.hostname);
    expect(own).toBe(pharma.node.get(BoundaryService).policyHash);
    expect(own).not.toBe(outcome?.decision?.policyHash);

    // Asked per **peer**, not per exchange (SUP-1399): one pass puts the same
    // exchange to every laboratory the pack names, so the hash alone names the
    // exchange and not the leg. The same hash against a host this node did not put
    // it to has no answer.
    expect(pharma.handshake.requesterPolicyHash(exchangeHash, pharma.hostname)).toBeUndefined();

    // And nothing at all for an exchange this node did not initiate, which is the
    // premise the three fail-closed guards rest on: the key is a digest the
    // *responder* echoed back, so a peer echoing another one gets no session
    // rather than one whose boundary can never have changed (ADR-010 §4.2).
    expect(pharma.handshake.requesterPolicyHash(`sha256/${'A'.repeat(43)}`, clinic.hostname)).toBeUndefined();
  }, 120_000);
});
