import { readFileSync } from 'node:fs';

import { PeerVerifier, TrustStore } from '@cohort-agent/peer-attestation';
import { buildPack } from '@cohort-agent/peer-attestation/testing';
import type { PackModel } from '@cohort-agent/schemas';
import { afterAll, describe, expect, it } from 'vitest';
import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { ClinicAgentService } from '../clinic-agent.service.js';
import type { CohortAssessment } from '../contracts.js';
import { RouterModelClient } from '../model/router-model.client.js';
import { clinicConfig } from './clinic-config.js';
import { committedCriteria } from './criteria.js';
import { LocalRecords } from './local-records.js';

/**
 * The whole agent against the real Confidential Router.
 *
 * Opt-in and skipped by default: CI has no business depending on a stand being up,
 * and this one spends a real API key. It is what makes the determinism claim
 * checkable with a language model rather than with a stand-in, so run it before a
 * recording and whenever the prompts change:
 *
 * ```
 * COHORT_LIVE_ROUTER_HOST=api.router.superprotocol.com \
 * COHORT_LIVE_ROUTER_ROOT_PEM=~/.sp-vm/azure-clusters/azure-prod/ca.pem \
 * COHORT_LIVE_ROUTER_DIGEST=<the digest the pack approves> \
 * COHORT_LIVE_ROUTER_KEY=<the stand key, from the organization pack> \
 * pnpm --filter @cohort-agent/node test -- --run src/agent/__tests__/live-router.spec.ts
 * ```
 *
 * `COHORT_LIVE_ROUTER_MODEL` overrides the model (default `qwen/qwen3-coder-next`)
 * and `COHORT_LIVE_ROUTER_CLOUD_BUILD` the collecting cloud's API build.
 */
const host = process.env.COHORT_LIVE_ROUTER_HOST;
const rootPath = process.env.COHORT_LIVE_ROUTER_ROOT_PEM?.replace(/^~/, process.env.HOME ?? '~');
const digest = process.env.COHORT_LIVE_ROUTER_DIGEST;
const apiKey = process.env.COHORT_LIVE_ROUTER_KEY;
const live = Boolean(host && rootPath && digest && apiKey);

const MODEL: PackModel = {
  basePath: '/v1',
  name: process.env.COHORT_LIVE_ROUTER_MODEL ?? 'qwen/qwen3-coder-next',
  apiKey: apiKey ?? '',
  // The settings the recording is reproducible under (docs/local-agent.md).
  sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 4096 },
};

const verifiers: PeerVerifier[] = [];
afterAll(async () => {
  await Promise.all(verifiers.splice(0).map((verifier) => verifier.close()));
});

async function liveAgent(): Promise<{ agent: ClinicAgentService; receipts: RecordingReceipts }> {
  const pem = readFileSync(rootPath as string, 'utf8');
  const certificates = pem.split(/(?=-----BEGIN CERTIFICATE-----)/).filter((block) => block.includes('BEGIN'));
  const cloudBuild = process.env.COHORT_LIVE_ROUTER_CLOUD_BUILD ?? 'live';
  const { pack, officer } = await buildPack({
    organization: 'clinic',
    roots: certificates.map((certificate, index) => ({
      cloud: 'live',
      name: `router-root-${index}`,
      pem: certificate,
    })),
    peers: [],
    approvedDigests: [
      { hostname: host as string, cloudBuild, listingVersion: 'router', digest: (digest as string).toLowerCase() },
    ],
    modelEndpoint: { hostname: host as string, cloud: 'live', cloudBuild },
  });
  const trust = await TrustStore.load(pack, { expectedOfficerKid: officer.kid });
  const receipts = new RecordingReceipts();
  const verifier = new PeerVerifier({ trust, receipts });
  verifiers.push(verifier);

  const config = clinicConfig({ trust, model: MODEL });
  return {
    receipts,
    agent: new ClinicAgentService(config, receipts, new RouterModelClient(config, verifier), new LocalRecords()),
  };
}

/**
 * What a live run reproduces, and what it does not.
 *
 * Measured against `qwen/qwen3-coder-next` on 2026-12-27, after the SUP-1278 fixes, over three
 * consecutive runs of the whole 120-note corpus: `needs-lab` on `biomarker.x.presence` every time,
 * nothing refused or at most a note or two, 120 notes read. Before the fixes the same suite
 * answered a cohort of 0 three times out of three; between the two, with only the prompts fixed,
 * the decision flapped `needs-lab` / `answerable` / `needs-lab` on one note in 120 claiming a class
 * the corpus never mentions (`coverageFloor` in `cohort.ts` is what settled that).
 *
 * The **decision** is reproducible and is what the acceptance asks for. The **count** is not: it
 * moves with two things the model decides. Its plan picks the narrowing terms, so how many notes
 * are read at all varies (120 or 83 of the same corpus — the assessment reports `notesRead` against
 * `notesConsidered`, so a short read is visible rather than silent). And its reading of `age.band`
 * matches an age to the nearest band *label* rather than to the band's range, so a note or two
 * lands in the neighbouring band; measured cohorts of 45, 45 and 46 against the corpus's own 47,
 * with `dx.primary` and `therapy.line` exact over thirty readings.
 *
 * So this suite asserts the decision exactly, and otherwise asserts the two *shapes* of the defect
 * it exists for rather than a number it cannot promise: nothing systematically refused, a cohort
 * that is not empty, and no criterion that removed every candidate. The exact 47 is the
 * deterministic suite's assertion, where the reading is code.
 */

describe.skipIf(!live)('the local agent against the live Confidential Router', () => {
  /** Every criterion matched something, nothing was answered from the wrong list. */
  const expectHealthy = (assessment: CohortAssessment): void => {
    expect(assessment.notesConsidered).toBe(120);
    expect(assessment.notesRead).toBeGreaterThan(0);

    // A model answering from the wrong list refuses *every* note — 120 of 120 is what this looked
    // like before SUP-1278. A handful is the model occasionally naming an id it was not sent, and
    // those notes are excluded from the cohort rather than counted wrongly.
    expect(assessment.notesRefused).toBeLessThanOrEqual(Math.floor(assessment.notesRead / 10));

    // The defect itself, as a floor: a criterion that matched nothing at all produced a cohort of
    // zero that read as healthy.
    expect(assessment.matchingCount).toBeGreaterThan(0);
    for (const entry of assessment.dropout) {
      expect(entry.share, `${entry.criterionId} removed every candidate`).toBeLessThan(1);
    }
  };

  it('reaches the conclusion the recording rests on', async () => {
    const { agent } = await liveAgent();
    const assessment = await agent.assess(committedCriteria());

    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expectHealthy(assessment);
  }, 600_000);

  /**
   * And again, because "across runs" is the acceptance's own word. The decision and the missing
   * class are identical; the count is not compared, for the reason recorded above.
   */
  it('reaches it again, with the same decision', async () => {
    const first = await (await liveAgent()).agent.assess(committedCriteria());
    const second = await (await liveAgent()).agent.assess(committedCriteria());

    expect(second.decision).toBe(first.decision);
    expect(second.missingAttributeClasses).toEqual(first.missingAttributeClasses);
    expectHealthy(first);
    expectHealthy(second);
  }, 1_200_000);
});
