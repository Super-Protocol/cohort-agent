import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BoundaryEngine, exchangeHash, loadEntityStore, loadPolicySet, verifyPolicySet } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type { AdmittedCaller, ExchangeRequest, OrganizationPack } from '@cohort-agent/schemas';
import { organizationPackSchema } from '@cohort-agent/schemas';
import { beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';
import { RecordingReceipts } from '../__tests__/recording-receipts.js';
import type { BoundaryService } from '../boundary/boundary.service.js';
import type { NodeConfig } from '../config/node-config.js';
import { InboundHandshakeService } from './inbound-handshake.service.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function packOf(organization: string): OrganizationPack {
  return organizationPackSchema.parse(
    JSON.parse(readFileSync(join(repoRoot, 'policies', organization, 'pack.json'), 'utf8')),
  );
}

function hostnameOf(organization: string): string {
  return `${organization}.conf-apps.superprotocol.dev`;
}

function spiffeIdOf(organization: string, digest: string): string {
  return `spiffe://${hostnameOf(organization)}/cohort-agent/node/${digest.slice(0, 12)}`;
}

/** The facts a gate establishes about a caller before anything reaches the node. */
function callerOf(organization: string, overrides: Partial<AdmittedCaller> = {}): AdmittedCaller {
  const pack = packOf(organization);
  const approved = (pack.trust.approvedDigests as { hostname: string; digest: string }[]).find(
    (entry) => entry.hostname === hostnameOf(organization),
  );
  const digest = approved?.digest ?? pack.trust.boundary.evidenceDigest;
  return {
    hostname: hostnameOf(organization),
    keyId: `${organization}-identity`,
    evidenceDigest: digest,
    identityHash: `sha256/${'i'.repeat(43)}`,
    tlsFingerprint: `sha256/${'t'.repeat(43)}`,
    spiffeId: spiffeIdOf(organization, digest),
    policyHash: `sha256/${'p'.repeat(43)}`,
    policySigner: pack.officer.kid,
    exchangeHash: `sha256/${'x'.repeat(43)}`,
    proofJws: 'aaa.bbb.ccc',
    ...overrides,
  };
}

function requestFrom(organization: string, overrides: Record<string, unknown> = {}): ExchangeRequest {
  const caller = callerOf(organization);
  const clinic = packOf('clinic');
  return {
    subject: { type: 'agent', id: caller.spiffeId, properties: { instance: 'i-01' } },
    action: { name: 'exchange' },
    resource: { type: 'dataset', id: 'clinic-records' },
    context: {
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
      attributeClasses: ['dx.c50', 'biomarker.x.presence', 'age.band'],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
      passportDepth: clinic.trust.boundary.passportScope.depth,
      passportKMin: clinic.trust.boundary.passportScope.kMin,
      passportKMax: clinic.trust.boundary.passportScope.kMax,
      ...overrides,
    },
  } as ExchangeRequest;
}

/**
 * The responder's state machine, with the real engine of a committed policy set
 * and the gate's envelope handed in directly.
 *
 * Every case here is about what the node does with facts the gate established:
 * which outcomes are decisions, which are errors, and what it refuses before the
 * engine runs at all.
 */
describe('the responder-side handshake', () => {
  let service: InboundHandshakeService;
  let receipts: RecordingReceipts;
  /** The engine port itself, so a case can say the engine never ran. */
  let evaluate: MockInstance<BoundaryEngine['evaluate']>;

  beforeAll(async () => {
    const organization = 'lab-a';
    const directory = join(repoRoot, 'policies', organization);
    const pack = packOf(organization);
    const policySet = await verifyPolicySet(await loadPolicySet({ organization, directory }), pack.officer);
    const engine = new BoundaryEngine(policySet, await loadEntityStore(directory));
    evaluate = vi.spyOn(engine, 'evaluate');

    receipts = new RecordingReceipts();
    const config = {
      organization,
      boundary: pack.trust.boundary,
    } as unknown as NodeConfig;
    service = new InboundHandshakeService(config, receipts, { engine } as unknown as BoundaryService);
  });

  const decide = async (organization: string, request: ExchangeRequest, overrides: Partial<AdmittedCaller> = {}) =>
    await service.decide({
      caller: callerOf(organization, { exchangeHash: await exchangeHash(request), ...overrides }),
      exchangeRequest: request,
    });

  it('admits a request whose principal is the caller the gate attested', async () => {
    const decision = await decide('clinic', requestFrom('clinic'));
    expect(decision.outcome).toBe('ADMITTED');
    expect(decision.passport?.exchangeHash).toBe(decision.exchangeHash);
  });

  it('refuses a request whose principal is somebody else, before the engine', async () => {
    // An attested Clinic submitting a request whose principal is Pharma's. The
    // policies do not read `principal.*`, so the decision would not move — but
    // the receipt and the replay would name Pharma, and a session that cannot be
    // attributed is worse than no session.
    const request = requestFrom('clinic');
    const forged = {
      ...request,
      subject: { ...request.subject, id: spiffeIdOf('pharma', packOf('pharma').trust.boundary.evidenceDigest) },
    } as ExchangeRequest;

    const evaluations = receipts.named(SPAN.handshakePolicyEvaluate).length;
    evaluate.mockClear();

    const decision = await decide('clinic', forged);
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('names spiffe://pharma.conf-apps.superprotocol.dev');
    // No evaluation happened at all: the engine port was not called, and the
    // receipt stream grew by no evaluation span.
    expect(evaluate).not.toHaveBeenCalled();
    expect(receipts.named(SPAN.handshakePolicyEvaluate)).toHaveLength(evaluations);
  });

  it('refuses a request that does not hash to what the caller was attested for', async () => {
    const request = requestFrom('clinic');
    const decision = await service.decide({
      caller: callerOf('clinic', { exchangeHash: `sha256/${'z'.repeat(43)}` }),
      exchangeRequest: request,
    });
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.protocol');
  });

  it('reports an unknown principal as an error and not as a refusal', async () => {
    const request = requestFrom('clinic');
    const stranger = {
      ...request,
      subject: { ...request.subject, id: 'spiffe://stranger.example.org/cohort-agent/node/000000000000' },
    } as ExchangeRequest;
    const decision = await decide('clinic', stranger, {
      hostname: 'stranger.example.org',
      evidenceDigest: '0'.repeat(64),
    });
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('not in this organization');
  });

  it('reports an unknown resource as an error and not as a refusal', async () => {
    const request = requestFrom('clinic');
    const elsewhere = { ...request, resource: { type: 'dataset', id: 'someone-elses-records' } } as ExchangeRequest;
    const decision = await decide('clinic', elsewhere);
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('resource');
  });

  it('reports an envelope the published schema does not describe as an error', async () => {
    const decision = await service.decide({ caller: callerOf('clinic'), exchangeRequest: { nonsense: true } });
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.protocol');
  });

  it('declines a proposal its boundary refuses, with the engine diagnostics', async () => {
    const decision = await decide('clinic', requestFrom('clinic', { rawRecords: true }));
    expect(decision.outcome).toBe('DECLINED');
    expect(decision.stage).toBe('boundary.responder');
    expect(decision.evaluation?.context.reason_admin.cedar.determining_policies).toEqual(['clinic-no-raw-records']);
    // Raising k cannot help when raw records are forbidden, so nothing is offered.
    expect(decision.counterProposal).toBeUndefined();
  });

  it('records an outcome receipt for every answer it gives, errors included', async () => {
    const before = receipts.named(SPAN.handshakeOutcome).length;
    await decide('clinic', requestFrom('clinic'));
    await service.decide({ caller: callerOf('clinic'), exchangeRequest: { nonsense: true } });
    const outcomes = receipts.named(SPAN.handshakeOutcome).slice(before);
    expect(outcomes.map((span) => span.attributes.outcome)).toEqual(['ADMITTED', 'ERROR']);
    expect(outcomes.at(-1)?.status).toBe('error');
  });
});
