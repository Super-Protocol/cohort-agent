import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { afterEach, describe, expect, it } from 'vitest';

import { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
import { CLINIC_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import { Cohort } from '../testing/cohort.js';
import type { RecordingReceipts } from '../testing/recording-receipts.js';

/**
 * What starts a session on a real deployment, and what carries an answer back.
 *
 * The SUP-1269 decision, exercised: on `cohort-dev` nothing outside a Pod can reach
 * `/internal/*`, so the node that holds a study brief is the thing that begins the first act. It
 * waits until its own evidence and the peer's are readable — a cluster space that is not published
 * yet has no routable hostname, and that is a retry, not a failure — then attests the peer,
 * evaluates its own proposal against its own boundary, handshakes, and sends the criteria.
 */
describe('the node starts its own session', () => {
  let cohort: Cohort | null = null;

  afterEach(async () => {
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

  it('waits for a peer’s evidence and gives up without sending anything', async () => {
    cohort = await start(PHARMA_BRIEF);
    const pharma = cohort.peer('pharma');
    // The cloud gateway in front of the Clinic goes away: its hostname stops answering at all,
    // which is what an unpublished cluster space looks like from outside.
    await cohort.peer('clinic').fake.close();

    const [outcome] = await pharma.driver.openingAct();
    expect(outcome?.stage).toBe('evidence');
    // It retried rather than failing on the first unanswered request.
    expect(pharma.driver.readinessAttempts).toBeGreaterThan(2);
    // And nothing was sent: no handshake was started, so no message was evaluated at all.
    expect((pharma.receipts as RecordingReceipts).named(SPAN.egressMessage)).toEqual([]);
    expect(cohort.peer('clinic').nodeRequests).toEqual([]);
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
