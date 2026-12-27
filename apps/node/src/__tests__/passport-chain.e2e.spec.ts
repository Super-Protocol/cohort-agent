import { issueDelegatedPassport, type PassportIssuer } from '@cohort-agent/passport';
import { SPAN } from '@cohort-agent/receipts';
import type { HandshakeDecision, PassportChain, PassportClaims } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import type { PassportPlan } from '../passport/passport.service.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * Pharma → Clinic → Lab A: the chain, and what it refuses (SUP-1247 acceptance).
 *
 * Three real nodes, each a gate and a node of its own, with the committed packs and the
 * committed officer-signed policy sets. Pharma asks the Clinic; the Clinic, acting under the
 * passport Pharma issued, asks a laboratory. The question the suite answers is the one the
 * storyboard puts on screen: can the laboratory end up holding more than Pharma's original
 * request carried? It cannot, and the last case is a Clinic that tries.
 */
describe('the agent passport, Pharma to Clinic to Lab A', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a']);
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  /** Pharma's originating request, which is the root of a fresh chain. */
  const pharmaAsks = async (): Promise<HandshakeDecision> =>
    await cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });

  /** The Clinic bringing in a laboratory on that task, which is a delegation. */
  const clinicDelegates = async (taskId: string): Promise<HandshakeDecision> =>
    await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL, attributeClasses: ['biomarker.x.presence'] },
      taskId,
    });

  describe('the originating request', () => {
    it('is admitted under a root passport the Clinic then holds', async () => {
      const decision = await pharmaAsks();
      expect(decision.outcome).toBe('ADMITTED');
      expect(decision.passport?.depth).toBe(0);
      expect(decision.passport?.parentJti).toBeUndefined();
      expect(decision.passport?.chainId).toBe(decision.passport?.jti);
      expect(decision.passport?.scope).toMatchObject({ kMin: 10, kMax: 20 });

      // The Clinic kept it: a node delegates from the passport it was admitted under and from
      // nothing else, so what it holds is what bounds everything downstream.
      const held = cohort.peer('clinic').passportStore.find(decision.passport?.taskId ?? '');
      expect(held?.leaf.jti).toBe(decision.passport?.jti);
      expect(held?.leaf.scope.kMax).toBe(20);
    });
  });

  describe('the delegation', () => {
    it('narrows, and the laboratory can see what it narrowed from', async () => {
      const first = await pharmaAsks();
      const second = await clinicDelegates(first.passport?.taskId ?? '');

      expect(second.outcome).toBe('ADMITTED');
      expect(second.passport?.depth).toBe(1);
      expect(second.passport?.parentJti).toBe(first.passport?.jti);
      expect(second.passport?.chainId).toBe(first.passport?.jti);
      expect(second.passport?.taskId).toBe(first.passport?.taskId);
      // The task stays Pharma's request however far it travels, and the Clinic is named as the
      // party acting on its behalf (RFC 8693's shape).
      expect(second.passport?.issuer).toBe(cohort.peer('clinic').svid);
      expect(second.passport?.audience).toBe(cohort.peer('lab-a').svid);

      // One attribute class instead of three, and never a wider bound than Pharma granted.
      expect(second.passport?.scope.attributeClasses).toEqual(['biomarker.x.presence']);
      expect(second.passport?.parentScope?.attributeClasses).toEqual(['age.band', 'biomarker.x.presence', 'dx.c50']);
      expect(second.passport?.scope.kMax).toBeLessThanOrEqual(second.passport?.parentScope?.kMax ?? 0);
      expect(second.passport?.scope.kMin).toBeGreaterThanOrEqual(second.passport?.parentScope?.kMin ?? 0);
    });

    it('is verified against Pharma, a cloud the laboratory never talked to', async () => {
      const first = await pharmaAsks();
      await clinicDelegates(first.passport?.taskId ?? '');

      // The root link was issued by Pharma, so Lab A had to attest Pharma itself, over a
      // pinned channel, against the root and digest its own pack carries (ADR-005 item 4).
      const labA = cohort.peer('lab-a');
      const verified = labA.receipts.named(SPAN.passportVerify).at(-1);
      expect(verified?.attributes['narrowing.ok']).toBe(true);
      expect(verified?.attributes['token.issuer_source']).toBe('caller');
      expect(verified?.attributes['token.chain_jti']).toHaveLength(2);

      const attested = labA.receipts
        .named('handshake.peer.identity')
        .filter((span) => span.attributes['peer.hostname'] === cohort.peer('pharma').hostname);
      expect(attested.length).toBeGreaterThan(0);
    });

    it('records the chain on both sides as identifiers, and never as tokens', async () => {
      const first = await pharmaAsks();
      const second = await clinicDelegates(first.passport?.taskId ?? '');

      const issued = cohort.peer('clinic').receipts.named(SPAN.passportIssue).at(-1);
      expect(issued?.attributes['token.jti']).toBe(second.passport?.jti);
      expect(issued?.attributes['token.parent_jti']).toBe(first.passport?.jti);
      expect(issued?.attributes['token.depth']).toBe(1);
      expect(issued?.attributes['token.scope_hash']).toBe(second.passport?.scopeHash);
    });
  });

  describe('a Clinic that tries to hand a laboratory more than it holds', () => {
    it('is stopped by its own issuer when only the scope is widened', async () => {
      // The narrowing rule is checked before anything is signed, so a node asking its own
      // issuer for a ceiling it was not granted never puts a token on the wire at all.
      const first = await pharmaAsks();
      const labA = cohort.peer('lab-a');
      const before = labA.nodeRequests.length;

      const widenPlan = widenTheScope(cohort.peer('clinic'));
      try {
        const decision = await clinicDelegates(first.passport?.taskId ?? '');
        expect(decision.outcome).toBe('ERROR');
        expect(decision.reason).toContain('would widen its scope');
      } finally {
        widenPlan.mockRestore();
      }

      expect(labA.nodeRequests.slice(before)).toEqual([]);
    });

    it('is blocked by the laboratory when it widens anyway, with a receipt that says why', async () => {
      const first = await pharmaAsks();
      const clinic = cohort.peer('clinic');
      const labA = cohort.peer('lab-a');
      const sessionsBefore = labA.sessions.live().length;
      const evaluationsBefore = labA.receipts.named(SPAN.handshakePolicyEvaluate).length;

      // A Clinic whose issuer check was fed the wrong parent: every signature is real, the
      // chain's shape is right, the request's context agrees with the token it travels with —
      // and the ceiling is 50 where Pharma granted 20. Only the chain shows it.
      const widenPlan = widenTheScope(clinic);
      const widenToken = vi
        .spyOn(clinic.passports, 'present')
        .mockImplementation(async (args) => await forgeWidened(clinic, args));

      let decision: HandshakeDecision;
      try {
        decision = await clinicDelegates(first.passport?.taskId ?? '');
      } finally {
        widenToken.mockRestore();
        widenPlan.mockRestore();
      }

      expect(decision.outcome).toBe('BLOCKED');
      expect(decision.stage).toBe('passport.narrowing');
      expect(decision.reason).toContain('passport.scope-widened');
      expect(decision.reason).toContain('k-ceiling-falls');
      expect(decision.sessionId).toBeUndefined();

      // The receipt the acceptance criterion asks for: the step, the rule and the link.
      const refusal = labA.receipts.named(SPAN.passportVerify).at(-1);
      expect(refusal?.attributes['narrowing.ok']).toBe(false);
      expect(refusal?.attributes['passport.reason']).toBe('passport.scope-widened');
      expect(refusal?.attributes['passport.stage']).toBe('narrowing');
      expect(refusal?.attributes['passport.link']).toBe(1);
      expect(String(refusal?.attributes['passport.detail'])).toContain('kMax rose from 20 to 50');

      // And nothing else happened: no boundary was asked, no session exists. A widened
      // passport is a caller this node will not serve, not a privacy decision (ADR-003 item 4).
      expect(labA.receipts.named(SPAN.handshakePolicyEvaluate).length).toBe(evaluationsBefore);
      expect(labA.sessions.live()).toHaveLength(sessionsBefore);
    });
  });

  describe('a task nobody delegated', () => {
    it('cannot be continued by a node that holds no passport for it', async () => {
      const decision = await clinicDelegates('ffffffffffffffff');
      expect(decision.outcome).toBe('ERROR');
      expect(decision.reason).toContain('no live passport for task');
    });
  });
});

/** Makes a node plan the leg with a ceiling of 50, which its passport does not grant. */
function widenTheScope(peer: Peer) {
  const passports = peer.passports;
  const real = passports.plan.bind(passports);
  return vi.spyOn(passports, 'plan').mockImplementation((args) => {
    const plan = real(args);
    if ('error' in plan) return plan;
    return { ...plan, scope: { ...plan.scope, kMax: 50 } };
  });
}

/**
 * A delegation signed against a parent whose scope has been overstated.
 *
 * The issuer's own check passes — it compared the child against the claim it was handed — and
 * the token that comes out is signed by the real identity key, so the only thing that can
 * catch it is the receiver comparing the child against the parent **that travels with it**.
 */
async function forgeWidened(
  peer: Peer,
  args: { plan: PassportPlan; audience: string; exchangeHash: string; purpose: PassportClaims['task']['purpose'] },
): Promise<{ chain: PassportChain; claims: PassportClaims }> {
  const parent = args.plan.parent;
  if (parent === undefined) throw new Error('this leg is not a delegation');

  const identity = peer.node.get(NodeIdentityService);
  const boundary = peer.node.get(BoundaryService);
  const config = peer.node.get<NodeConfig>(NODE_CONFIG);
  const issuer: PassportIssuer = {
    svid: identity.svid,
    key: identity.identityKey,
    policy: { hash: boundary.engine.policyHash, signer: config.officer.kid },
  };

  const overstated: PassportClaims = { ...parent.leaf, scope: { ...parent.leaf.scope, kMax: 50 } };
  const issued = await issueDelegatedPassport({
    issuer,
    parent: overstated,
    audience: args.audience,
    scope: args.plan.scope,
    exchangeHash: args.exchangeHash,
  });
  return { chain: [...parent.chain, issued.token], claims: issued.claims };
}
