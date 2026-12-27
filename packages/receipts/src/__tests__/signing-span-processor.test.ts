import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPAN } from '../attributes.js';
import { jcs } from '../jcs.js';
import { verifyDetached } from '../jws.js';
import { importPublicKey } from '../keys.js';
import { createReceiptRecorder } from '../tracer.js';

const encoder = new TextEncoder();

const FACTS = {
  sessionId: 'session-1',
  spiffeId: 'spiffe://clinic.example/cohort-agent/clinic/0123456789ab/instance-1',
  evidenceDigest: 'f'.repeat(64),
  cloudBuild: 'build-523-release',
  evidenceHost: 'clinic.example',
};

async function recorder() {
  const root = await mkdtemp(join(tmpdir(), 'cohort-receipts-'));
  return createReceiptRecorder({ root, node: 'clinic', facts: FACTS });
}

describe('the signing span processor', () => {
  it('signs every span that ends, over {resource, scope, span}', async () => {
    const receipts = await recorder();
    const span = receipts.tracer.startSpan(SPAN.egressMessage);
    span.setAttribute('message.schema', 'CohortResult');
    span.end();
    await receipts.flush();

    const entries = await receipts.store.readReceipts();
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    if (!entry) throw new Error('no receipt');
    expect(entry.payload.resource).toBeDefined();
    expect(entry.payload.scope).toBeDefined();

    const key = await importPublicKey(receipts.receiptKey.publicJwk);
    const verified = await verifyDetached(entry.jws, encoder.encode(jcs(entry.payload)), key);
    expect(verified.ok).toBe(true);
    await receipts.shutdown();
  });

  it('covers the resource attributes, which live outside the span in OTLP', async () => {
    const receipts = await recorder();
    receipts.tracer.startSpan(SPAN.policyLoaded).end();
    await receipts.flush();
    const entry = (await receipts.store.readReceipts())[0];
    if (!entry) throw new Error('no receipt');

    const key = await importPublicKey(receipts.receiptKey.publicJwk);
    const tampered = {
      ...entry.payload,
      resource: {
        attributes: [{ key: 'cohort.node.evidence_digest', value: { stringValue: 'a' } }],
      },
    };
    const verified = await verifyDetached(entry.jws, encoder.encode(jcs(tampered)), key);
    expect(verified.ok).toBe(false);
    await receipts.shutdown();
  });

  it('drains the queue on flush, so the last span of a session is signed', async () => {
    const receipts = await recorder();
    for (let index = 0; index < 20; index += 1) {
      receipts.tracer.startSpan(SPAN.handshakePolicyEvaluate).end();
    }
    receipts.tracer.startSpan(SPAN.handshakeOutcome).end();
    await receipts.flush();

    const entries = await receipts.store.readReceipts();
    expect(entries).toHaveLength(21);
    expect(receipts.processor.signedCount).toBe(21);
    const names = entries.map((entry) => (entry.payload.span as { name: string }).name);
    expect(names.at(-1)).toBe(SPAN.handshakeOutcome);
    await receipts.shutdown();
  });

  it('writes the journal as one line per receipt', async () => {
    const receipts = await recorder();
    receipts.tracer.startSpan(SPAN.psiRun).end();
    receipts.tracer.startSpan(SPAN.egressMessage).end();
    await receipts.flush();
    const journal = await readFile(receipts.store.journalPath, 'utf8');
    expect(journal.trimEnd().split('\n')).toHaveLength(2);
    await receipts.shutdown();
  });

  it('raises on shutdown when a span could not be signed', async () => {
    const receipts = await recorder();
    await receipts.store.close();
    receipts.tracer.startSpan(SPAN.handshakeOutcome).end();
    await expect(receipts.flush()).rejects.toThrow();
  });
});
