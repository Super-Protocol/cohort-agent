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
 * What a live run reproduces.
 *
 * Measured against `qwen/qwen3-coder-next` on 2026-12-27 over the whole 120-note corpus. The
 * history is worth keeping, because it is what each assertion below was bought with:
 *
 *  - before SUP-1278 the suite answered a cohort of **0** three times out of three — the model
 *    answered every `criterionId` from the attribute-class list and the code accepted it;
 *  - with the prompts fixed the decision flapped `needs-lab` / `answerable` / `needs-lab` on one
 *    note in 120 claiming a class the corpus never mentions (`coverageFloor` settled that);
 *  - then the decision was exact every time, and only the **count** still moved: 45, 45, 46
 *    against the corpus's own 47. Two things moved it, and SUP-1280 took both away. Asked for
 *    `age.band` directly, the model matched an age to the nearest band *label* rather than to the
 *    band's range, so a note or two landed in the neighbouring band — the extraction now asks for
 *    the age and the node derives the band. And the plan's narrowing terms decided which notes
 *    were read at all (83 on one run, 120 on the next) — a corpus that fits the tool limit is now
 *    read whole.
 *
 * So the count is asserted exactly again, as the deterministic suite asserts it, and `notesRead`
 * is asserted to equal `notesConsidered`: what a live run still decides is the per-note reading,
 * and over this corpus that reading is exact on all three criteria.
 */
describe.skipIf(!live)('the local agent against the live Confidential Router', () => {
  /** The cohort the corpus holds, read by a language model: every note, nothing refused, 47. */
  const expectTheCorpusItself = (assessment: CohortAssessment): void => {
    expect(assessment.notesConsidered).toBe(120);
    // The corpus fits the tool limit, so the whole of it is read and the plan narrows nothing
    // (SUP-1280). Before that the same corpus read 83 notes on one run and 120 on the next.
    expect(assessment.notesRead).toBe(assessment.notesConsidered);
    expect(assessment.notesRefused).toBe(0);

    // The number on screen. A criterion answered from the wrong list used to remove every
    // candidate and leave a cohort of zero that read as healthy (SUP-1278); a band matched to the
    // nearest label used to leave it at 45 or 46 (SUP-1280).
    expect(assessment.matchingCount).toBe(47);
    for (const entry of assessment.dropout) {
      expect(entry.share, `${entry.criterionId} removed every candidate`).toBeLessThan(1);
    }
  };

  it('reaches the conclusion the recording rests on, and the count the corpus holds', async () => {
    const { agent } = await liveAgent();
    const assessment = await agent.assess(committedCriteria());

    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expectTheCorpusItself(assessment);
  }, 600_000);

  /**
   * And again, because "across runs" is the acceptance's own word — and the count is part of what
   * is compared now, which is the stronger claim the recording rests on (SUP-1280, SUP-1252).
   */
  it('reaches it again, with the same decision and the same count', async () => {
    const first = await (await liveAgent()).agent.assess(committedCriteria());
    const second = await (await liveAgent()).agent.assess(committedCriteria());

    expect(second.decision).toBe(first.decision);
    expect(second.matchingCount).toBe(first.matchingCount);
    expect(second.missingAttributeClasses).toEqual(first.missingAttributeClasses);
    expectTheCorpusItself(first);
    expectTheCorpusItself(second);
  }, 1_200_000);
});
