import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppendOnlyViolation, ReceiptStore } from '../src/store.js'

async function store(): Promise<ReceiptStore> {
  const root = await mkdtemp(join(tmpdir(), 'cohort-receipts-'))
  return ReceiptStore.open(root, 'session-1', 'clinic')
}

const entry = (spanId: string) => ({
  spanId,
  jws: 'header..signature',
  payload: { resource: {}, scope: {}, span: { spanId } },
})

describe('the receipt store is append-only', () => {
  it('appends receipts in the order they were signed', async () => {
    const receipts = await store()
    await receipts.appendReceipt(entry('a'.repeat(16)))
    await receipts.appendReceipt(entry('b'.repeat(16)))
    expect((await receipts.readReceipts()).map((item) => item.spanId)).toEqual([
      'a'.repeat(16),
      'b'.repeat(16),
    ])
  })

  it('keeps concurrent appends from interleaving', async () => {
    const receipts = await store()
    await Promise.all(
      Array.from({ length: 24 }, (_unused, index) =>
        receipts.appendReceipt(entry(String(index).padStart(16, '0'))),
      ),
    )
    const lines = await receipts.readReceipts()
    expect(lines).toHaveLength(24)
    expect(new Set(lines.map((item) => item.spanId)).size).toBe(24)
  })

  it('treats a repeated put of identical bytes as done', async () => {
    const receipts = await store()
    await receipts.putMessage('a'.repeat(64), { messageType: 'CohortResult' })
    await receipts.putMessage('a'.repeat(64), { messageType: 'CohortResult' })
    const stored = await readFile(
      join(receipts.bundleDir, 'messages', `${'a'.repeat(64)}.json`),
      'utf8',
    )
    expect(JSON.parse(stored)).toEqual({ messageType: 'CohortResult' })
  })

  it('refuses to replace a file with other bytes', async () => {
    const receipts = await store()
    await receipts.putMessage('a'.repeat(64), { messageType: 'CohortResult' })
    await expect(
      receipts.putMessage('a'.repeat(64), { messageType: 'LabRequest' }),
    ).rejects.toThrow(AppendOnlyViolation)
  })

  it('refuses a path outside the bundle', async () => {
    const receipts = await store()
    expect(() => receipts.putArtifact('../escaped.json', '{}')).toThrow(AppendOnlyViolation)
  })

  it('refuses writes once the session is closed', async () => {
    const receipts = await store()
    await receipts.close()
    expect(receipts.closed).toBe(true)
    expect(() => receipts.appendReceipt(entry('c'.repeat(16)))).toThrow(AppendOnlyViolation)
  })

  it('keeps the journal out of the bundle directory', async () => {
    const receipts = await store()
    await receipts.appendReceipt(entry('d'.repeat(16)))
    expect(receipts.journalPath.startsWith(receipts.bundleDir)).toBe(false)
  })
})
