import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DisplayNames } from '../verify/brief.js';
import { Bundle } from '../verify/bundle.js';
import { type Finding, StepRecorder } from '../verify/report.js';
import type { Receipt } from '../verify/spans.js';
import type { EvidenceOutcome } from '../verify/steps/evidence.js';
import { checkModel } from '../verify/steps/model.js';
import type { LoadedTrust } from '../verify/trust.js';

/**
 * The model endpoint of an organization whose trust in force is not in the
 * bundle (ADR-010 §4.4, SUP-1452).
 *
 * The third place the rule reaches, after the per-peer digest check of step 2 and
 * the entity-set rebuild of step 5 — and the one that is easiest to believe is
 * out of reach. It is not: an applied generation carries a **whole** trust
 * section, and `set.imported` appends the newest section of another deployment's
 * archive verbatim (§3.7), so `trust.modelEndpoint` and the Router's approved
 * digest are both things a generation can move. Strip that generation out of the
 * bundle and the endpoint left behind is the officer pack's.
 *
 * Checked over `checkModel` directly rather than over a session, for the reason
 * `outcome-lines.spec.ts` gives about its own step: what decides this is a shape
 * of the trust — a section in force that the bundle does not carry — and building
 * it end to end would mean importing a foreign archive into a live cohort to
 * assert one branch.
 *
 * Both directions, so the guard is what the test is about and not the fixture:
 * with the gap unreported the digest really is failed, and with it reported
 * nothing is.
 */
describe('the model endpoint of an organization whose trust in force is missing', () => {
  const ROUTER = 'router.conf-apps.superprotocol.dev';
  const CLOUD_BUILD = 'api-6d36444';
  /** What the call records the Router attesting to: approved by the generation that is gone. */
  const ATTESTED = 'a'.repeat(64);

  let bundle: Bundle;
  let dir: string;

  beforeAll(async () => {
    // A bundle with nothing in it but a manifest: the endpoint's own archived
    // evidence is a separate clause this step prints as "not proven" either way,
    // and what is under test is the verdict over the digest.
    dir = await mkdtemp(join(tmpdir(), 'cohort-verify-model-in-force-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      `${JSON.stringify({ sessionId: 's-model', participants: ['clinic'], files: {} })}\n`,
      'utf8',
    );
    bundle = await Bundle.open(dir);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** The officer pack's section: it declares the endpoint and approves no version of it. */
  const trustOf = (incomplete?: LoadedTrust['incomplete']): LoadedTrust =>
    ({
      organization: 'clinic',
      peers: [],
      modelEndpoint: { hostname: ROUTER, cloud: 'router-cloud', cloudBuild: CLOUD_BUILD },
      store: { approvedDigests: () => [] as string[], identityProvider: null },
      ...(incomplete === undefined ? {} : { incomplete }),
    }) as unknown as LoadedTrust;

  /** One signed `agent.model.call`, as a node writes it. */
  const call: Receipt = {
    node: 'clinic',
    spanId: 'b'.repeat(16),
    name: 'agent.model.call',
    payload: {} as Receipt['payload'],
    attributes: {
      'model.endpoint_host': ROUTER,
      'model.evidence_digest': ATTESTED,
      'model.name': 'qwen',
      'model.signer_binding': 'not-hardware-bound',
    },
    resourceAttributes: {},
    error: false,
  };

  async function findingsOf(incomplete?: LoadedTrust['incomplete']): Promise<Finding[]> {
    const trusts = [trustOf(incomplete)];
    const step = new StepRecorder(9, 'model', 'model endpoint');
    await checkModel({
      bundle,
      step,
      names: new DisplayNames(trusts, new Map([['clinic', 'clinic.example']])),
      receipts: [call],
      trusts,
      evidence: { verified: new Map(), required: new Set(), roots: [] } as EvidenceOutcome,
      window: { startedAt: Date.parse('2027-01-01T08:00:00Z'), endedAt: Date.parse('2027-01-01T08:10:00Z') },
    });
    return step.findings;
  }

  it('is failed against the pack when nothing says a generation was in force', async () => {
    const failures = (await findingsOf()).filter((finding) => finding.status === 'failed');

    // The behaviour this guard changes, pinned so the test below cannot pass for
    // the wrong reason: a pack that approves no version of the Router really does
    // fail the call that names one.
    expect(failures.map((finding) => finding.line)).toEqual([
      `clinic: ${ROUTER} attested to ${ATTESTED}, which its pack does not approve for cloud build ${CLOUD_BUILD}`,
    ]);
  });

  it('decides nothing when the generation in force is not in the bundle', async () => {
    const findings = await findingsOf({ generation: 1, key: 'trust/clinic.applied-trust-g1.json' });

    /* Step 2 has named the missing part; this step makes no claim about a
       document the node was not using. The waiver still prints — it is about the
       endpoint's signer and not about anybody's trust section (ADR-001 item 6). */
    expect(findings.filter((finding) => finding.status === 'failed')).toEqual([]);
    expect(findings.some((finding) => finding.line.startsWith('model endpoint signer:'))).toBe(true);
  });
});
