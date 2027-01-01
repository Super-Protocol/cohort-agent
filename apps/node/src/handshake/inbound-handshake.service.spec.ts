import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BoundaryEngine,
  evaluatedStore,
  exchangeHash,
  loadEntityStore,
  loadPolicySet,
  verifyPolicySet,
} from '@cohort-agent/boundary';
import {
  buildIdentityDocument,
  generateNodeKeys,
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  sha256Of,
} from '@cohort-agent/peer-attestation';
import { buildPki, type Pki } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type { AdmittedCaller, AdmittedPassport, ExchangeRequest, OrganizationPack } from '@cohort-agent/schemas';
import { organizationPackSchema } from '@cohort-agent/schemas';
import { beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';
import type { BoundaryService } from '../boundary/boundary.service.js';
import type { PassportCheck, PassportService } from '../passport/passport.service.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { RecordingBundle } from '../testing/recording-bundle.js';
import { RecordingReceipts } from '../testing/recording-receipts.js';
import { RecordingRecorders } from '../testing/recording-recorders.js';
import { ADMITTED_EXCHANGE_TTL_MS, AdmittedExchangeStore } from './admitted-exchange.store.js';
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

/** The real identity documents the envelopes below summarise, one per deployment. */
const documents = new Map<string, IdentityDocument>();

async function documentOf(hostname: string, evidenceDigest: string): Promise<IdentityDocument> {
  const key = `${hostname}:${evidenceDigest}`;
  const held = documents.get(key);
  if (held !== undefined) return held;
  const built = await buildIdentityDocument({
    hostname,
    evidenceDigest,
    spiffeId: `spiffe://${hostname}/cohort-agent/node/${evidenceDigest.slice(0, 12)}`,
    instance: 'i-01',
    keys: await generateNodeKeys(),
  });
  documents.set(key, built);
  return built;
}

function digestOf(organization: string): string {
  const pack = packOf(organization);
  const approved = (pack.trust.approvedDigests as { hostname: string; digest: string }[]).find(
    (entry) => entry.hostname === hostnameOf(organization),
  );
  return approved?.digest ?? pack.trust.boundary.evidenceDigest;
}

/**
 * A real TLS leaf for a hostname, and the fingerprint of it the envelope carries.
 *
 * Real and not a placeholder PEM, because the node checks that the leaf the gate forwarded is the
 * leaf it fingerprinted (SUP-1453) — the pair is archived into the session bundle and `verify`
 * re-checks exactly that binding. Built once per hostname: a PKI is the slowest thing in this
 * suite.
 */
const LEAVES = new Map<string, Promise<{ pem: string; fingerprint: string }>>();

function leafOf(hostname: string): Promise<{ pem: string; fingerprint: string }> {
  const held = LEAVES.get(hostname);
  if (held !== undefined) return held;
  const built = (async () => {
    const pki: Pki = await buildPki(hostname);
    return { pem: pki.leaf.pem, fingerprint: await sha256Of(new Uint8Array(pki.leaf.cert.rawData)) };
  })();
  LEAVES.set(hostname, built);
  return built;
}

/**
 * The facts a gate establishes about a caller before anything reaches the node.
 *
 * The identity document is a real signed one, because the node checks the envelope against it:
 * a summary that does not describe the document it travels with is a bug in this Pod, and the
 * cases below say so.
 */
async function callerOf(organization: string, overrides: Partial<AdmittedCaller> = {}): Promise<AdmittedCaller> {
  const pack = packOf(organization);
  // The document describes the deployment the envelope names, overrides included: a case about
  // an unknown principal is not a case about an inconsistent envelope, and conflating the two
  // would hide whichever check runs first.
  const hostname = overrides.hostname ?? hostnameOf(organization);
  const evidenceDigest = overrides.evidenceDigest ?? digestOf(organization);
  const identity = await documentOf(hostname, evidenceDigest);
  const leaf = await leafOf(hostname);
  return {
    hostname,
    keyId: identity.keys.identity.kid,
    evidenceDigest,
    identityHash: await identityHashOf(identity),
    tlsFingerprint: leaf.fingerprint,
    spiffeId: identity.spiffeId,
    instance: identity.instance,
    identity: identity as unknown as AdmittedCaller['identity'],
    evidenceBundleJson: `{"digest":"${evidenceDigest}"}`,
    tlsLeafPem: leaf.pem,
    policyHash: `sha256/${'p'.repeat(43)}`,
    policySigner: pack.officer.kid,
    exchangeHash: `sha256/${'x'.repeat(43)}`,
    proofJws: 'aaa.bbb.ccc',
    passportChain: ['a.root.token'],
    ...overrides,
  };
}

function requestFrom(organization: string, overrides: Record<string, unknown> = {}): ExchangeRequest {
  const clinic = packOf('clinic');
  return {
    subject: { type: 'agent', id: spiffeIdOf(organization, digestOf(organization)), properties: { instance: 'i-01' } },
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
      passportDepth: 0,
      passportKMin: clinic.trust.boundary.passportScope.kMin,
      passportKMax: clinic.trust.boundary.passportScope.kMax,
      ...overrides,
    },
  } as ExchangeRequest;
}

/** The passport the stubbed check reports as admitted; the chain itself is checked elsewhere. */
const ADMITTED_PASSPORT: AdmittedPassport = {
  jti: '0123456789abcdef',
  chainId: '0123456789abcdef',
  taskId: 'fedcba9876543210',
  depth: 0,
  maxDepth: 2,
  issuer: `spiffe://${hostnameOf('clinic')}/cohort-agent/node/45ef61b52212/i-01`,
  audience: `spiffe://${hostnameOf('lab-a')}/cohort-agent/node/45ef61b52212/i-01`,
  issuedAt: '2026-12-27T12:00:00.000Z',
  expiresAt: '2026-12-27T12:15:00.000Z',
  exchangeHash: `sha256/${'x'.repeat(43)}`,
  scopeHash: `sha256/${'s'.repeat(43)}`,
  scope: {
    attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'],
    outputKinds: ['range'],
    kMin: 10,
    kMax: 20,
    roundingWidthMin: 20,
    notAfter: '2026-12-27T12:15:00.000Z',
  },
};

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
  let bundle: RecordingBundle;
  let admitted: AdmittedExchangeStore;
  let projection: SessionProjection;
  let recorders: RecordingRecorders;
  /** The engine port itself, so a case can say the engine never ran. */
  let evaluate: MockInstance<BoundaryEngine['evaluate']>;
  /** What the passport check answers. The chain itself is `@cohort-agent/passport`'s suite. */
  let passportAnswer: PassportCheck;

  beforeAll(async () => {
    const organization = 'lab-a';
    const directory = join(repoRoot, 'policies', organization);
    const pack = packOf(organization);
    const policySet = await verifyPolicySet(await loadPolicySet({ organization, directory }), pack.officer);
    /* The **evaluated** set, as the node builds it: the signed store plus one
       `Cohort::Agent` per approved `(hostname, digest)` (SUP-1428). The signed
       store alone names no principal at all, so every case here would be an ERROR
       at the pre-check and none of them would be about the boundary. */
    const roles = new Map(pack.trust.peers.map((peer) => [peer.hostname, peer.role ?? '']));
    const own = `${organization}.conf-apps.superprotocol.dev`;
    const engine = new BoundaryEngine(
      policySet,
      await evaluatedStore(await loadEntityStore(directory), [
        ...(pack.trust.approvedDigests as { hostname: string; digest: string }[])
          .filter((approved) => roles.has(approved.hostname) || approved.hostname === own)
          .map((approved) => ({
            hostname: approved.hostname,
            digest: approved.digest,
            role: roles.get(approved.hostname) ?? pack.trust.boundary.role,
          })),
        { hostname: own, digest: pack.trust.boundary.evidenceDigest, role: pack.trust.boundary.role },
      ]),
    );
    evaluate = vi.spyOn(engine, 'evaluate');

    receipts = new RecordingReceipts();
    passportAnswer = { ok: true, chain: {} as never, admitted: ADMITTED_PASSPORT };
    const passports = {
      verify: async (): Promise<PassportCheck> => passportAnswer,
    } as unknown as PassportService;
    admitted = new AdmittedExchangeStore();
    bundle = new RecordingBundle();
    projection = new SessionProjection();
    recorders = new RecordingRecorders(receipts, bundle.asService, projection);
    service = new InboundHandshakeService(
      recorders.asRecorders,
      { engine } as unknown as BoundaryService,
      passports,
      admitted,
    );
  });

  const decide = async (organization: string, request: ExchangeRequest, overrides: Partial<AdmittedCaller> = {}) =>
    await service.decide({
      caller: await callerOf(organization, { exchangeHash: await exchangeHash(request), ...overrides }),
      exchangeRequest: request,
    });

  /**
   * A refusal a reader cannot replay is a refusal they have to take on trust, so everything this
   * side will be asked to justify is archived before it decides anything (ADR-006 decision 5,
   * SUP-1250). A DECLINED exchange is archived exactly like an admitted one.
   */
  it('archives the request, the entity set, the caller’s document and evidence, and its proof before deciding', async () => {
    const declined = await decide('clinic', requestFrom('clinic', { minSampleSize: 1 }));
    expect(declined.outcome).toBe('DECLINED');

    expect(bundle.kinds('exchange').map((artifact) => artifact.subject)).toContain(declined.exchangeHash);
    expect(bundle.kinds('caller').map((artifact) => artifact.subject)).toEqual(['clinic.conf-apps.superprotocol.dev']);
    expect(bundle.kinds('proof')).toHaveLength(1);
    expect(bundle.kinds('passports')).toHaveLength(1);
    // Every probe of the counter-proposal search is a real evaluation with its own exchange hash,
    // so each one needs its own archived request or `verify` has a span it cannot replay.
    expect(bundle.kinds('exchange').length).toBeGreaterThan(1);
  });

  /**
   * The responder has to remember what it agreed to, or a later message on the session can only be
   * checked against itself — and a message's contents are not a credential (SUP-1248).
   */
  it('records what it admitted, so a later message can be bound to it', async () => {
    const request = requestFrom('clinic');
    const decision = await decide('clinic', request);
    expect(decision.outcome).toBe('ADMITTED');

    const [recorded] = admitted.live();
    expect(recorded?.exchangeHash).toBe(hexDigest(decision.exchangeHash));
    expect(recorded?.callerHost).toBe('clinic.conf-apps.superprotocol.dev');
    expect(recorded?.proposal.minSampleSize).toBe(request.context.minSampleSize);
    expect(recorded?.proposal.attributeClasses).toEqual(request.context.attributeClasses);
    // And the chain the caller presented, which a `LabRequest` on this agreement is held to
    // (SUP-1401): the message declares the credential its data leg runs under, and the only one
    // this exchange may run under is this.
    expect(recorded?.passportChain).toEqual(['a.root.token']);
    // And it is only findable for the caller it was admitted for, on a session the gate issued.
    const hash = hexDigest(decision.exchangeHash);
    expect(admitted.find(hash, 'pharma.conf-apps.superprotocol.dev', 's-1')).toBeNull();
    expect(admitted.find(hash, 'clinic.conf-apps.superprotocol.dev', '')).toBeNull();

    // The gate issues the session id after this answer, so the first message on the exchange is
    // what binds it — and a second session cannot then drive the same agreement.
    expect(admitted.find(hash, 'clinic.conf-apps.superprotocol.dev', 's-1')?.sessionId).toBe('s-1');
    expect(admitted.find(hash, 'clinic.conf-apps.superprotocol.dev', 's-2')).toBeNull();
    expect(admitted.find(hash, 'clinic.conf-apps.superprotocol.dev', 's-1')?.sessionId).toBe('s-1');
  });

  /**
   * The same agreement, kept twice over and for two different lifetimes: the store holds what a
   * later message may be bound to and expires with the gate's session, and the projection holds
   * what this node admitted, which the console reads long after any session (SUP-1347).
   */
  it('keeps the admitted proposal for the console after the agreement has expired', async () => {
    const request = requestFrom('clinic');
    const decision = await decide('clinic', request);
    expect(decision.outcome).toBe('ADMITTED');

    expect(projection.lastRequestOf('clinic.conf-apps.superprotocol.dev')).toEqual({
      outputKind: request.context.outputKind,
      minSampleSize: request.context.minSampleSize,
      roundingWidth: request.context.roundingWidth,
      attributeClasses: request.context.attributeClasses,
      rawRecords: request.context.rawRecords,
      freeText: request.context.freeText,
      purpose: request.context.purpose,
    });

    // The store's own lifetime run out: nothing may be held to the agreement any more, and what
    // this node admitted is unchanged.
    expect(admitted.withTtl(0).live()).toEqual([]);
    expect(admitted.find(hexDigest(decision.exchangeHash), 'clinic.conf-apps.superprotocol.dev', 's-1')).toBeNull();
    expect(projection.lastRequestOf('clinic.conf-apps.superprotocol.dev')?.minSampleSize).toBe(
      request.context.minSampleSize,
    );
    admitted.withTtl(ADMITTED_EXCHANGE_TTL_MS);
  });

  it('keeps no last request for a peer whose request it refused', async () => {
    const declined = await decide('lab-a', requestFrom('lab-a', { minSampleSize: 1 }));
    expect(declined.outcome).toBe('DECLINED');
    expect(projection.lastRequestOf('lab-a.conf-apps.superprotocol.dev')).toBeUndefined();
  });

  it('records nothing for a request it did not admit', async () => {
    const request = requestFrom('clinic');
    // Below the Clinic's own floor, so its engine yields no permit.
    request.context.minSampleSize = 1;
    const declined = await decide('clinic', request);
    expect(declined.outcome).toBe('DECLINED');
    expect(admitted.find(hexDigest(declined.exchangeHash), 'clinic.conf-apps.superprotocol.dev', 's-1')).toBeNull();
  });

  it('admits a request whose principal is the caller the gate attested', async () => {
    const decision = await decide('clinic', requestFrom('clinic'));
    expect(decision.outcome).toBe('ADMITTED');
    expect(decision.passport?.jti).toBe(ADMITTED_PASSPORT.jti);
    expect(decision.passport?.scope).toEqual(ADMITTED_PASSPORT.scope);
  });

  it('blocks a caller whose passport chain the check refused, before the engine', async () => {
    // A widened scope is a caller this node will not serve. It is not DECLINED: no boundary
    // declined anything, and the engine was never asked (ADR-003 item 4, ADR-005 item 3).
    const request = requestFrom('clinic');
    passportAnswer = {
      ok: false,
      stage: 'narrowing',
      reason: 'passport.scope-widened',
      detail: 'k-ceiling-falls: kMax rose from 20 to 50',
      link: 1,
    };
    evaluate.mockClear();

    const decision = await decide('clinic', request);
    expect(decision.outcome).toBe('BLOCKED');
    expect(decision.stage).toBe('passport.narrowing');
    expect(decision.reason).toContain('passport.scope-widened');
    expect(decision.reason).toContain('k-ceiling-falls');
    expect(decision.passport).toBeUndefined();
    expect(evaluate).not.toHaveBeenCalled();

    passportAnswer = { ok: true, chain: {} as never, admitted: ADMITTED_PASSPORT };
  });

  it('errors on an envelope whose summary does not describe the document it carries', async () => {
    // The gate established every fact itself; the node still checks that the document it
    // forwarded is the one those facts summarise, because the passport chain is verified
    // against the identity key inside it.
    const request = requestFrom('clinic');
    const decision = await decide('clinic', request, { keyId: 'some-other-key' });
    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('identity key');
  });

  it('errors on a forwarded TLS leaf that is not the leaf the envelope fingerprinted', async () => {
    // The leaf and the evidence beside it are archived into the session bundle and `verify`
    // re-checks exactly this binding, so a disagreement between the gate and the node is said
    // here and not as a FAILED verdict on a reader's machine days later (SUP-1453).
    const other = await leafOf('lab-a.conf-apps.superprotocol.dev');
    const decision = await decide('clinic', requestFrom('clinic'), { tlsLeafPem: other.pem });

    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('the forwarded TLS leaf fingerprints to');
  });

  it('errors on a forwarded TLS leaf that does not parse at all', async () => {
    const decision = await decide('clinic', requestFrom('clinic'), {
      tlsLeafPem: '-----BEGIN CERTIFICATE-----\nnot-a-certificate\n-----END CERTIFICATE-----\n',
    });

    expect(decision.outcome).toBe('ERROR');
    expect(decision.stage).toBe('error.pre-check');
    expect(decision.reason).toContain('does not parse');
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
      caller: await callerOf('clinic', { exchangeHash: `sha256/${'z'.repeat(43)}` }),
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
    const decision = await service.decide({ caller: await callerOf('clinic'), exchangeRequest: { nonsense: true } });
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
    await service.decide({ caller: await callerOf('clinic'), exchangeRequest: { nonsense: true } });
    const outcomes = receipts.named(SPAN.handshakeOutcome).slice(before);
    expect(outcomes.map((span) => span.attributes.outcome)).toEqual(['ADMITTED', 'ERROR']);
    expect(outcomes.at(-1)?.status).toBe('error');
  });
});
