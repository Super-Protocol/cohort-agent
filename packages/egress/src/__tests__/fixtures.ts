import type { AdmittedSession, DraftCohortResult, PolicyVocabulary } from '../index.js';

export const EXCHANGE_HASH = 'a'.repeat(64);
export const COHORT_HANDLE = 'b'.repeat(32);
export const POLICY_HASH = 'c'.repeat(64);
export const SPAN_ID = '0123456789abcdef';
export const PASSPORT = 'eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUiLCJzdWIiOiJzcGlmZmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';

/** The vocabulary a clinic's policy set declares (ADR-003 decision 1). */
export const VOCABULARY: PolicyVocabulary = {
  purposes: ['oncology-trial-feasibility'],
  attributeClasses: ['diagnosis', 'lab-result'],
  criterionIds: ['age', 'diagnosis-code', 'biomarker'],
  criterionValues: ['c34.1', 'c34.9', 'egfr-positive'],
};

export const NOW = Date.parse('2026-12-27T12:00:00Z');

export const session = (overrides: Partial<AdmittedSession> = {}): AdmittedSession => ({
  sessionId: 'session-1',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  peerSpiffeId: 'spiffe://lab-a.example/cohort-agent/lab/0123456789ab',
  scope: {
    attributeClasses: ['diagnosis', 'lab-result'],
    outputKinds: ['aggregate', 'range', 'psi-cardinality'],
    minSampleSize: 10,
    roundingWidth: 20,
    notAfter: '2026-12-27T12:10:00Z',
  },
  passportChain: [PASSPORT],
  policyHash: POLICY_HASH,
  ...overrides,
});

export const criteria = () => ({
  messageType: 'CohortCriteria' as const,
  exchangeHash: EXCHANGE_HASH,
  purpose: 'oncology-trial-feasibility',
  outputKind: 'range' as const,
  attributeClasses: ['diagnosis', 'lab-result'],
  criteria: [{ id: 'age', op: 'between' as const, value: { low: 50, high: 75 } }],
});

export const labRequest = () => ({
  messageType: 'LabRequest' as const,
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  attributeClass: 'lab-result',
  psi: {
    protocol: 'ecdh-psi-p256' as const,
    dataStructure: 'raw' as const,
    revealIntersection: false as const,
    outputKind: 'psi-cardinality' as const,
  },
  passportChain: [PASSPORT],
});

export const psiRound = () => ({
  messageType: 'PsiRound' as const,
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  protocol: 'ecdh-psi-p256' as const,
  round: 1,
  payload: Buffer.from('blinded-set').toString('base64'),
});

/** A result as `apps/node` assembles it: an exact count and exact shares, before the gateway. */
export const draftResult = (n: number): DraftCohortResult => ({
  messageType: 'CohortResult',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  cohortSize: { kind: 'count', n },
  dropoutFactor: [{ criterionId: 'age', share: { kind: 'exact', value: 0.12 } }],
  provenance: {
    psiResultHash: 'd'.repeat(64),
    policyHash: POLICY_HASH,
    receiptSpanIds: [SPAN_ID],
  },
});

export const envelope = (payload: unknown): unknown => ({
  kind: 'message',
  messageId: 'm-1',
  role: 'agent',
  parts: [{ kind: 'data', data: payload }],
});

export const BUDGET = { remainingForChain: 3, remainingForDay: 10 };
