import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AdmittedSession,
  createEgressGateway,
  type EgressConfig,
  type EgressDecision,
  type PolicyVocabulary,
} from '@cohort-agent/egress'
import { describe, expect, it, vi } from 'vitest'
import { SPAN } from '../src/attributes.js'
import { exportBundle } from '../src/bundle.js'
import type { ReceiptStore } from '../src/store.js'
import type { ReceiptRecorder } from '../src/tracer.js'
import { NODE, startSession } from './helpers/session.js'
import { attributeOf, verifyBundle } from './helpers/verify-bundle.js'

const EXCHANGE_HASH = 'a'.repeat(64)
const COHORT_HANDLE = 'b'.repeat(32)
const POLICY_HASH = 'c'.repeat(64)

const VOCABULARY: PolicyVocabulary = {
  purposes: ['oncology-trial-feasibility'],
  attributeClasses: ['diagnosis', 'lab-result'],
  criterionIds: ['age', 'biomarker'],
  criterionValues: ['egfr-positive'],
}

const session: AdmittedSession = {
  sessionId: 'session-1',
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  peerSpiffeId: 'spiffe://pharma.example/cohort-agent/pharma/0123456789ab',
  scope: {
    attributeClasses: ['diagnosis', 'lab-result'],
    outputKinds: ['aggregate', 'range'],
    minSampleSize: 10,
    roundingWidth: 20,
    notAfter: '2099-01-01T00:00:00Z',
  },
  passportChain: ['eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJvbmUifQ.c2lnbmF0dXJlLXBsYWNlaG9sZGVy'],
  policyHash: POLICY_HASH,
}

const config: EgressConfig = { vocabulary: VOCABULARY }

const result = (criterionId: string) => ({
  messageType: 'CohortResult' as const,
  exchangeHash: EXCHANGE_HASH,
  cohortHandle: COHORT_HANDLE,
  cohortSize: { kind: 'count' as const, n: 47 },
  dropoutFactor: [{ criterionId, share: { kind: 'exact' as const, value: 0.12 } }],
  provenance: { policyHash: POLICY_HASH, receiptSpanIds: ['0123456789abcdef'] },
})

const envelope = (payload: unknown) => ({
  kind: 'message',
  messageId: 'm-1',
  role: 'agent',
  parts: [{ kind: 'data', data: payload }],
})

/**
 * What `apps/node` will do with every decision: one `egress.message` receipt with the attributes
 * the gateway produced, and the message itself in the bundle when it was allowed.
 */
function recordDecisions(recorder: ReceiptRecorder, store: ReceiptStore) {
  return async (decision: EgressDecision): Promise<void> => {
    const span = recorder.tracer.startSpan(SPAN.egressMessage)
    for (const [key, value] of Object.entries(decision.receipt)) {
      if (value !== undefined) span.setAttribute(key, value)
    }
    span.end()
    if (decision.decision === 'allow') {
      await store.putMessage(decision.messageHash, decision.payload)
    }
  }
}

describe('a boundary crossing, end to end', () => {
  it('records what crossed and what was refused, in one verifiable bundle', async () => {
    const { recorder } = await startSession('session-e2e')
    const dispatch = vi.fn(async () => ({ accepted: true }))
    const gateway = createEgressGateway({
      dispatch,
      config,
      onDecision: recordDecisions(recorder, recorder.store),
    })
    const budget = { remainingForChain: 3, remainingForDay: 10 }

    // 1. A well-formed result crosses, bounded by the admitted k and width.
    const allowed = await gateway.send({
      schema: 'CohortResult',
      envelope: envelope(result('age')),
      session,
      budget,
    })
    expect(allowed.decision).toBe('allow')

    // 2. The same result with free text where a criterion id belongs does not. There is no
    //    free-text field in any schema, so the schema is what refuses it — rule 2 is structural,
    //    exactly as ADR-004 argues, and the string rule below is the independent second layer.
    const freeText = await gateway.send({
      schema: 'CohortResult',
      envelope: envelope(result('patients aged 50 to 75 with egfr mutations')),
      session,
      budget: { remainingForChain: 2, remainingForDay: 9 },
    })
    expect(freeText.decision).toBe('reject')
    if (freeText.decision !== 'reject') return
    expect(freeText.rule).toBe('schema-validation')
    expect(freeText.reason).toContain('/dropoutFactor/0/criterionId')
    expect(freeText.reason).not.toContain('patients')

    // 3. A token the policy's vocabulary does not declare is refused by the string rule, which
    //    does not depend on the schema having the right pattern.
    const unknownToken = await gateway.send({
      schema: 'CohortResult',
      envelope: envelope(result('free-text-note')),
      session,
      budget: { remainingForChain: 2, remainingForDay: 9 },
    })
    expect(unknownToken.decision).toBe('reject')
    if (unknownToken.decision !== 'reject') return
    expect(unknownToken.rule).toBe('string-discipline')
    expect(unknownToken.reason).toContain('criterionIds')

    expect(dispatch).toHaveBeenCalledTimes(1)

    await recorder.flush()
    const exported = await exportBundle(recorder.store, { participants: [NODE, 'pharma'] })
    await recorder.store.close()

    // 4. The bundle holds all three egress receipts, each naming the rule that decided it.
    const otlp = JSON.parse(
      await readFile(join(exported.bundleDir, 'spans', `${NODE}.otlp.json`), 'utf8'),
    )
    const spans = otlp.resourceSpans[0].scopeSpans[0].spans as unknown[]
    const egressSpans = spans.filter(
      (span) => (span as { name: string }).name === SPAN.egressMessage,
    )
    expect(egressSpans).toHaveLength(3)

    const allowedSpan = egressSpans.find((span) => attributeOf(span, 'egress.decision') === 'allow')
    const refusedSpan = egressSpans.find(
      (span) => attributeOf(span, 'egress.rule') === 'schema-validation',
    )
    const vocabularySpan = egressSpans.find(
      (span) => attributeOf(span, 'egress.rule') === 'string-discipline',
    )
    if (!allowedSpan || !refusedSpan || !vocabularySpan) {
      throw new Error('expected one allowed and two refused receipts')
    }

    expect(attributeOf(allowedSpan, 'message.schema')).toBe('CohortResult')
    expect(attributeOf(allowedSpan, 'egress.k')).toBe('10')
    expect(attributeOf(allowedSpan, 'egress.width')).toBe('20')
    expect(attributeOf(allowedSpan, 'egress.suppressed')).toBe('false')
    expect(attributeOf(allowedSpan, 'budget.remaining')).toBe('2')

    expect(attributeOf(refusedSpan, 'egress.decision')).toBe('reject')
    expect(attributeOf(refusedSpan, 'egress.reason')).toContain('/dropoutFactor/0/criterionId')
    expect(attributeOf(vocabularySpan, 'egress.reason')).toContain('/dropoutFactor/*/criterionId')
    // A receipt says what was wrong, never what the text said.
    expect(attributeOf(refusedSpan, 'egress.reason')).not.toContain('patients')
    expect(attributeOf(vocabularySpan, 'egress.reason')).not.toContain('free-text-note')

    // 5. Only the message that crossed is in the bundle, and it carries the bounded values.
    const storedHash = attributeOf(allowedSpan, 'message.hash')
    if (!storedHash) throw new Error('the allowed receipt carries no message hash')
    const stored = JSON.parse(
      await readFile(join(exported.bundleDir, 'messages', `${storedHash}.json`), 'utf8'),
    )
    expect(stored.cohortSize).toEqual({ kind: 'range', low: 40, high: 60, width: 20 })
    expect(stored.dropoutFactor[0].share.kind).toBe('range')
    expect(
      Object.keys(exported.manifest.files).filter((file) => file.startsWith('messages/')),
    ).toHaveLength(1)

    // 6. A third party checks the whole thing without having written any of it.
    const report = await verifyBundle(exported.bundleDir, NODE)
    expect(report.failures).toEqual([])
    expect(report.lines.at(-1)).toBe('VERIFIED')
  })

  it('suppresses a cohort below the admitted k and says so in the receipt', async () => {
    const { recorder } = await startSession('session-e2e-suppressed')
    const dispatch = vi.fn(async () => ({ accepted: true }))
    const gateway = createEgressGateway({
      dispatch,
      config,
      onDecision: recordDecisions(recorder, recorder.store),
    })

    const sent = await gateway.send({
      schema: 'CohortResult',
      envelope: envelope({ ...result('age'), cohortSize: { kind: 'count', n: 9 } }),
      session,
      budget: { remainingForChain: 3, remainingForDay: 10 },
    })
    expect(sent.decision).toBe('allow')
    if (sent.decision !== 'allow') return
    expect(sent.payload.messageType === 'CohortResult' && sent.payload.cohortSize).toEqual({
      kind: 'suppressed',
      k: 10,
    })
    expect(sent.receipt['egress.suppressed']).toBe(true)

    await recorder.flush()
    const exported = await exportBundle(recorder.store)
    await recorder.store.close()
    const report = await verifyBundle(exported.bundleDir, NODE)
    expect(report.failures).toEqual([])
  })
})
