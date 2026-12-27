import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS } from '../src/index.js'
import { declaredPaths } from '../src/rules/declared-paths.js'
import { checkNoRecords } from '../src/rules/no-records.js'
import { checkStringDiscipline, fieldPolicyFor } from '../src/rules/string-discipline.js'
import { toSets } from '../src/vocabulary.js'
import { criteria, labRequest, psiRound, VOCABULARY } from './fixtures.js'

const vocabulary = toSets(VOCABULARY)

describe('string discipline', () => {
  it('accepts a message whose strings are vocabulary members', () => {
    expect(checkStringDiscipline(criteria(), fieldPolicyFor('CohortCriteria'), vocabulary).ok).toBe(
      true,
    )
  })

  it('rejects free text in a token field', () => {
    const payload = { ...criteria(), purpose: 'patients with advanced lung cancer' }
    const result = checkStringDiscipline(payload, fieldPolicyFor('CohortCriteria'), vocabulary)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toContain('/purpose')
  })

  it('never copies the rejected value into the diagnostics', () => {
    const secret = 'patient jane roe, mrn 4471'
    const payload = { ...criteria(), purpose: secret }
    const result = checkStringDiscipline(payload, fieldPolicyFor('CohortCriteria'), vocabulary)
    expect(result.ok === false && result.reason).not.toContain('jane')
    expect(result.ok === false && result.reason).toContain(`${secret.length}-character`)
  })

  it('rejects a token that is not in the policy vocabulary', () => {
    const payload = criteria()
    payload.attributeClasses = ['genomics']
    const result = checkStringDiscipline(payload, fieldPolicyFor('CohortCriteria'), vocabulary)
    expect(result.ok === false && result.reason).toContain('attributeClasses')
  })

  it('exempts the declared opaque fields, which cannot be token-shaped', () => {
    expect(checkStringDiscipline(labRequest(), fieldPolicyFor('LabRequest'), vocabulary).ok).toBe(
      true,
    )
    expect(checkStringDiscipline(psiRound(), fieldPolicyFor('PsiRound'), vocabulary).ok).toBe(true)
  })
})

describe('declared paths', () => {
  it('derives the pointer set from the schema, resolving refs and unions', () => {
    const paths = declaredPaths('CohortResult')
    expect(paths.has('/cohortSize/low')).toBe(true)
    expect(paths.has('/cohortSize/k')).toBe(true)
    expect(paths.has('/dropoutFactor/*/share/width')).toBe(true)
    expect(paths.has('/provenance/receiptSpanIds/*')).toBe(true)
    expect(paths.has('/patientId')).toBe(false)
  })

  it('covers both value shapes of a criterion', () => {
    const paths = declaredPaths('CohortCriteria')
    expect(paths.has('/criteria/*/value')).toBe(true)
    expect(paths.has('/criteria/*/value/*')).toBe(true)
    expect(paths.has('/criteria/*/value/low')).toBe(true)
  })
})

describe('no records', () => {
  const check = (
    name: Parameters<typeof checkNoRecords>[0],
    payload: unknown,
    limits = DEFAULT_LIMITS,
  ) =>
    checkNoRecords(
      name,
      payload,
      fieldPolicyFor(name),
      limits,
      Buffer.byteLength(JSON.stringify(payload)),
    )

  it('accepts an aggregate message', () => {
    expect(check('CohortCriteria', criteria()).ok).toBe(true)
  })

  it('rejects a key the schema does not declare, without asking Ajv', () => {
    const result = check('CohortCriteria', { ...criteria(), records: [{ mrn: '4471' }] })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toContain('/records')
  })

  it('rejects a payload that outgrows an aggregate', () => {
    const payload = { ...criteria(), purpose: 'x'.repeat(64) }
    const result = check('CohortCriteria', payload, { ...DEFAULT_LIMITS, maxPayloadBytes: 32 })
    expect(result.ok === false && result.reason).toContain('application bytes')
  })

  it('caps an opaque protocol field', () => {
    const result = check('PsiRound', psiRound(), { ...DEFAULT_LIMITS, maxOpaqueBytes: 4 })
    expect(result.ok === false && result.reason).toContain('opaque bytes')
  })

  it('does not count opaque protocol bytes against the application budget', () => {
    const payload = { ...psiRound(), payload: 'A'.repeat(4000) }
    const result = checkNoRecords(
      'PsiRound',
      payload,
      fieldPolicyFor('PsiRound'),
      { ...DEFAULT_LIMITS, maxPayloadBytes: 512 },
      Buffer.byteLength(JSON.stringify(payload)),
    )
    expect(result.ok).toBe(true)
  })

  it('rejects a payload nested deeper than an aggregate needs', () => {
    const result = check('CohortCriteria', criteria(), { ...DEFAULT_LIMITS, maxDepth: 2 })
    expect(result.ok === false && result.reason).toContain('nests deeper')
  })
})
