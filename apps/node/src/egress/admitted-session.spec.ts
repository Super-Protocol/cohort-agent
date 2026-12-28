import type { AdmittedPassport, ExchangeProposal, HandshakeDecision } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { AdmittedSessionError, admittedSessionOf, SESSION_LIFETIME_MS } from './admitted-session.js';

/**
 * The session the egress gateway bounds a message against. Pure, so it is unit-tested here and
 * exercised end to end against real handshakes in `__tests__/psi-session.e2e.spec.ts`.
 */
const PROPOSAL: ExchangeProposal = {
  outputKind: 'range',
  minSampleSize: 10,
  roundingWidth: 20,
  attributeClasses: ['dx.c50', 'age.band'],
  rawRecords: false,
  freeText: false,
  purpose: 'cohort-feasibility',
};

const EXCHANGE = `sha256/${'A'.repeat(43)}`;
const POLICY = `sha256/${'B'.repeat(43)}`;
const NOW = Date.parse('2026-12-27T12:00:00.000Z');

function passport(overrides: Partial<AdmittedPassport> = {}): AdmittedPassport {
  return {
    jti: '0123456789abcdef',
    chainId: '0123456789abcdef',
    taskId: 'fedcba9876543210',
    depth: 0,
    maxDepth: 2,
    issuer: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212/i-01',
    audience: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212/i-01',
    issuedAt: '2026-12-27T12:00:00.000Z',
    expiresAt: '2026-12-27T12:15:00.000Z',
    exchangeHash: EXCHANGE,
    scopeHash: `sha256/${'C'.repeat(43)}`,
    scope: {
      attributeClasses: ['dx.c50', 'age.band'],
      outputKinds: ['range'],
      kMin: 10,
      kMax: 20,
      roundingWidthMin: 20,
      notAfter: '2026-12-27T13:00:00.000Z',
    },
    ...overrides,
  } as AdmittedPassport;
}

function decision(overrides: Partial<HandshakeDecision> = {}): HandshakeDecision {
  return {
    outcome: 'ADMITTED',
    stage: 'boundary.admitted',
    reason: 'permitted',
    exchangeHash: EXCHANGE,
    sessionId: 'session-1',
    passport: passport(),
    ...overrides,
  } as HandshakeDecision;
}

const sessionOf = (overrides: Partial<HandshakeDecision> = {}) =>
  admittedSessionOf({
    decision: decision(overrides),
    proposal: PROPOSAL,
    peerSpiffeId: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
    cohortHandle: 'a'.repeat(32),
    policyHash: POLICY,
    now: NOW,
  });

describe('the session the gateway bounds against', () => {
  it('expires with the passport, not with a constant', () => {
    expect(sessionOf().scope.notAfter).toBe('2026-12-27T12:15:00.000Z');
  });

  it('takes the earlier of the token expiry and the scope it was issued under', () => {
    // Past the token the session has no credential; past the scope it has no permission. Either
    // bound ending first ends the session, so the one that is named is not the one that matters.
    const earlierScope = sessionOf({
      passport: passport({ scope: { ...passport().scope, notAfter: '2026-12-27T12:05:00.000Z' } }),
    });
    expect(earlierScope.scope.notAfter).toBe('2026-12-27T12:05:00.000Z');

    const earlierToken = sessionOf({ passport: passport({ expiresAt: '2026-12-27T12:02:00.000Z' }) });
    expect(earlierToken.scope.notAfter).toBe('2026-12-27T12:02:00.000Z');
  });

  it('falls back to the TTL the gate uses only when the decision carries no passport', () => {
    const { passport: _none, ...withoutPassport } = decision();
    const session = admittedSessionOf({
      decision: withoutPassport as HandshakeDecision,
      proposal: PROPOSAL,
      peerSpiffeId: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      cohortHandle: 'a'.repeat(32),
      policyHash: POLICY,
      now: NOW,
    });
    expect(session.scope.notAfter).toBe(new Date(NOW + SESSION_LIFETIME_MS).toISOString());
  });

  it('refuses a passport whose expiry cannot be read', () => {
    expect(() =>
      sessionOf({ passport: passport({ expiresAt: 'whenever', scope: { ...passport().scope, notAfter: 'later' } }) }),
    ).toThrow(/no readable expiry/);
  });

  it('re-spells both digests as the A2A schemas write them, and refuses one it cannot', () => {
    const session = sessionOf();
    expect(session.exchangeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(session.policyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(() => sessionOf({ exchangeHash: 'not-a-digest' as never })).toThrow(/not a sha-256 digest/);
  });

  it('admits nothing for an outcome that is not ADMITTED, or without a session id', () => {
    expect(() => sessionOf({ outcome: 'DECLINED' })).toThrow(AdmittedSessionError);
    expect(() => sessionOf({ sessionId: undefined })).toThrow(/without a session id/);
  });

  it('carries the proposed k and width, and only the output kind the exchange proposed', () => {
    const session = sessionOf();
    expect(session.scope.minSampleSize).toBe(10);
    expect(session.scope.roundingWidth).toBe(20);
    // `psi-cardinality` is not here and cannot be put here: a run is a Cedar decision on `RunPsi`
    // and `PsiRunGate` is what widens a scope on an ALLOW (SUP-1274).
    expect(session.scope.outputKinds).toEqual(['range']);
    // SUP-1247 issues the chain, but the decision carries the passport's facts and not its tokens,
    // so the chain is surfaced with the message that reads it (`LabRequest`, SUP-1248).
    expect(session.passportChain).toEqual([]);
  });
});
