import { readFileSync } from 'node:fs';

import { PeerVerifier, TrustStore } from '@cohort-agent/peer-attestation';
import { buildPack } from '@cohort-agent/peer-attestation/testing';
import type { PackModel } from '@cohort-agent/schemas';
import { afterAll, describe, expect, it } from 'vitest';
import { RecordingReceipts } from '../../__tests__/recording-receipts.js';
import { ClinicAgentService } from '../clinic-agent.service.js';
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

describe.skipIf(!live)('the local agent against the live Confidential Router', () => {
  /**
   * The acceptance criterion of SUP-1248, with a real model in the loop: the same
   * synthetic corpus and the same criteria lead to the same decision. The
   * *decision* and the missing attribute class are what the recording rests on, so
   * they are asserted strictly; the count is asserted too, because a count that
   * moved between takes would make the number on screen a different number.
   */
  it('reaches the same conclusion as the deterministic run', async () => {
    const { agent } = await liveAgent();
    const assessment = await agent.assess(committedCriteria());

    expect(assessment.decision).toBe('needs-lab');
    expect(assessment.missingAttributeClasses).toEqual(['biomarker.x.presence']);
    expect(assessment.notesConsidered).toBe(120);
    expect(assessment.matchingCount).toBe(47);
    expect(assessment.notesRefused).toBe(0);
  }, 600_000);

  it('reaches it again on a second run, with the same count', async () => {
    const first = await (await liveAgent()).agent.assess(committedCriteria());
    const second = await (await liveAgent()).agent.assess(committedCriteria());
    expect(second.decision).toBe(first.decision);
    expect(second.matchingCount).toBe(first.matchingCount);
    expect(second.missingAttributeClasses).toEqual(first.missingAttributeClasses);
  }, 1_200_000);
});
