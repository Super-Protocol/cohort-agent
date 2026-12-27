import type { CohortCriteria, CohortResult, LabRequest, PsiRound } from '../src/index.js'

export const EXCHANGE_HASH = 'a'.repeat(64)
export const COHORT_HANDLE = 'b'.repeat(32)
export const POLICY_HASH = 'c'.repeat(64)
export const SPAN_ID = '0123456789abcdef'
export const PASSPORT =
  'eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUiLCJzdWIiOiJzcGlmZmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'

export const cohortCriteria = (): CohortCriteria => ({
  messageType: 'CohortCriteria',
  exchangeHash: EXCHANGE_HASH,
  purpose: 'oncology-trial-feasibility',
  outputKind: 'range',
  attributeClasses: ['diagnosis', 'lab-result'],
  criteria: [
    { id: 'age', op: 'between', value: { low: 50, high: 75 } },
    { id: 'diagnosis-code', op: 'in', value: ['c34.1', 'c34.9'] },
    { id: 'biomarker', op: 'eq', value: 'egfr-positive' },
  ],
})

export const labRequest = (): LabRequest => ({
  messageType: 'LabRequest',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  attributeClass: 'lab-result',
  psi: {
    protocol: 'ecdh-psi-p256',
    dataStructure: 'raw',
    revealIntersection: false,
    outputKind: 'psi-cardinality',
  },
  passportChain: [PASSPORT],
})

export const psiRound = (): PsiRound => ({
  messageType: 'PsiRound',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  protocol: 'ecdh-psi-p256',
  round: 1,
  payload: Buffer.from('blinded-set').toString('base64'),
})

export const cohortResult = (): CohortResult => ({
  messageType: 'CohortResult',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
  dropoutFactor: [
    { criterionId: 'age', share: { kind: 'range', low: 0.1, high: 0.15, width: 0.05 } },
  ],
  provenance: {
    psiResultHash: 'd'.repeat(64),
    policyHash: POLICY_HASH,
    receiptSpanIds: [SPAN_ID],
  },
})

/** An A2A envelope in the JSON-RPC (v0.3) part encoding. */
export const dataEnvelope = (payload: unknown): unknown => ({
  kind: 'message',
  messageId: 'm-1',
  role: 'agent',
  parts: [{ kind: 'data', data: payload }],
})

/** The same envelope in the protobuf-derived encoding of the 1.x SDK types. */
export const protobufEnvelope = (payload: unknown): unknown => ({
  messageId: 'm-1',
  role: 'ROLE_AGENT',
  parts: [{ content: { $case: 'data', value: payload } }],
})
