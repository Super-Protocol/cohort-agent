import { readFileSync } from 'node:fs';

import { PeerVerifier, TrustStore } from '@cohort-agent/peer-attestation';
import { buildPack } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type { PackModel } from '@cohort-agent/schemas';
import { afterAll, describe, expect, it } from 'vitest';
import { SessionProjection } from '../../session/session-projection.service.js';
import { packSettings } from '../../testing/pack-settings.js';
import { RecordingBundle } from '../../testing/recording-bundle.js';
import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { RecordingRecorders } from '../../testing/recording-recorders.js';
import { ClinicAgentService } from '../clinic-agent.service.js';
import type { CohortAssessment } from '../contracts.js';
import { GuardrailsService } from '../model/guardrails.service.js';
import { RouterModelClient } from '../model/router-model.client.js';
import { clinicBoundary, clinicConfig } from './clinic-config.js';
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
 * COHORT_LIVE_ROUTER_KEY=<the stand key, from the pack's `credentials.modelApiKey`> \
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
  // The settings the recording is reproducible under (docs/local-agent.md). The key is not here:
  // it travels in the pack's unsigned `credentials` sibling and reaches the client through
  // `NodeConfig.modelApiKey` (SUP-1296).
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

  const config = clinicConfig({ trust, model: MODEL, modelApiKey: apiKey as string });
  return {
    receipts,
    agent: new ClinicAgentService(
      config,
      new RecordingRecorders(receipts, new RecordingBundle().asService, new SessionProjection()).asRecorders,
      new RouterModelClient(
        config,
        verifier,
        new RecordingBundle().asRecorders,
        // The live Router behind no sidecar: this suite is about the endpoint, and
        // a service that was never started reports no rails (`guardrails.spec.ts`
        // is what covers the hash check and `guardrails.e2e.spec.ts` the loop).
        new GuardrailsService(config, new RecordingBundle().asRecorders),
        packSettings(config),
      ),
      new LocalRecords(),
      clinicBoundary(),
    ),
  };
}

/**
 * What a live run reproduces.
 *
 * Measured against `qwen/qwen3-coder-next` on 2026-12-27. Before SUP-1278 this suite answered a
 * cohort of 0 three times out of three. Its first fix made the decision reproducible and left the
 * count moving — 45, 45 and 46 against the corpus's own 47 — for two reasons it recorded here and
 * deferred: the model was matching an age to the nearest band *label* rather than to the band's
 * range, and its plan chose the narrowing terms, so how much of the corpus was read at all varied.
 *
 * Both are closed now, and the count is asserted again:
 *
 *  - the model is asked for the **number** the note states and `normaliseValue` derives the band,
 *    so the one piece of arithmetic in the reading is the node's;
 *  - the narrowing the agent sends is the union of the plan's terms and the **deterministic
 *    plan's**, whose terms are the criterion values themselves. A plan may widen what is read and
 *    may not narrow it, so every note stating a value anyone asked about is read whatever the plan
 *    thought of — and a note the cohort depends on cannot go unread because the model chose a
 *    phrasing this corpus does not use.
 *
 * Consecutive runs after that: `needs-lab` on `biomarker.x.presence`, 120 considered, 83 read, 47
 * matching, nothing refused, plan source `model`, and identical dropout shares (`dx.primary`
 * 0.0482, `age.band` 0.2025, `therapy.line` 0.2540).
 *
 * Two more things the model decided and no longer does (SUP-1280), which is why `notesRead` is
 * asserted absolutely now:
 *
 *  - **which** notes are read. The floor stopped the count moving with the plan, but the plan still
 *    chose the 83 of 120 above, and that number is on the screen the recording shows. A corpus
 *    that fits one tool answer is read whole and narrowed by nothing; the floor is what a plan may
 *    not read less than above the limit.
 *  - **how many notes go in one prompt**. Ten per call misread one to two therapy lines in 120 — a
 *    different note each run, which moved the cohort between 44 and 48 once every note was being
 *    read. One note per call (`EXTRACTION_BATCH`) read the committed corpus exactly: 120 of 120
 *    diagnoses, ages and therapy lines over two note-by-note sweeps, and three consecutive full
 *    runs of this suite at 47.
 */

describe.skipIf(!live)('the local agent against the live Confidential Router', () => {
  /** Every criterion matched something, nothing was answered from the wrong list. */
  const expectHealthy = (assessment: CohortAssessment): void => {
    expect(assessment.notesConsidered).toBe(120);
    // Every note of it, because this corpus fits inside one tool answer (SUP-1280). What a live run
    // still decides is the reading of each note, and over this corpus that reading is exact.
    expect(assessment.notesRead).toBe(assessment.notesConsidered);

    // Nothing refused, and that is assertable now rather than bounded. A handful used to be the
    // model naming an attribute class nobody asked about — `dx.c34` beside the requested `dx.c50`,
    // about one note per run — and that entry is dropped now instead of costing the note. What is
    // left that can still refuse one is a criterion id from the wrong list, a batch that did not
    // parse, or an endpoint that could not be reached twice running: each is something a reader
    // should look at, and each should be legible as a refusal rather than as a short count.
    expect(assessment.notesRefused).toBe(0);

    // The corpus's own funnel (data/synthetic/README.md: 120 → 79 → 63 → 47), reached with a
    // language model doing the reading. A count of 0 reached while refusing nothing is what the
    // defect looked like, so the floor below it is asserted too: a criterion that removed every
    // candidate is the shape of an answer nobody understood.
    expect(assessment.matchingCount).toBe(47);
    for (const entry of assessment.dropout) {
      expect(entry.share, `${entry.criterionId} removed every candidate`).toBeLessThan(1);
    }
  };

  it('reaches the conclusion the recording rests on', async () => {
    const { agent, receipts } = await liveAgent();
    const assessment = await agent.assess(committedCriteria());

    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expectHealthy(assessment);
    // And the plan is the model's. Every live run used the deterministic fallback while the planner
    // was emitting whole criterion lines as ids, which `coversRequest` refuses — and the fallback's
    // wider narrowing was then the only reason the count had any recall at all (SUP-1278).
    expect(receipts.named(SPAN.agentPlan)[0]?.attributes['agent.plan_source']).toBe('model');
  }, 600_000);

  /** And again, because "across runs" is the acceptance's own word — count included, now. */
  it('reaches it again, with the same count', async () => {
    const first = await (await liveAgent()).agent.assess(committedCriteria());
    const second = await (await liveAgent()).agent.assess(committedCriteria());

    expect(second.decision).toBe(first.decision);
    expect(second.missingAttributeClasses).toEqual(first.missingAttributeClasses);
    expect(second.matchingCount).toBe(first.matchingCount);
    expectHealthy(first);
    expectHealthy(second);
  }, 1_200_000);
});
