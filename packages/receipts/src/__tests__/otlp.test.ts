import { describe, expect, it } from 'vitest';
import { SPAN } from '../attributes.js';
import { decodeReceipt, spanIdOf } from '../otlp.js';
import { startSession } from './helpers/session.js';

/**
 * A receipt read back out of the journal it was signed into (SUP-1438).
 *
 * The journal is the only record of a session that outlives the process — a node
 * re-opening a store on its claim has the spans and nothing else — so what
 * `decodeReceipt` answers has to be the object the emitter passed in. The
 * attributes in particular: they are written with a `cohort.` prefix and read
 * without one, and a second spelling on either side is how a replayed session ends
 * up projecting nothing at all.
 */
describe('a signed payload read back as the span it was written from', () => {
  it('carries the name, the span id, the time and every attribute shape the node writes', async () => {
    const { recorder } = await startSession('session-decode');
    const before = Date.now();
    const span = recorder.tracer.startSpan(SPAN.handshakeOutcome);
    span.setAttributes({
      'cohort.outcome': 'ADMITTED',
      'cohort.peer.hostname': 'lab-a.swarm.superprotocol.dev',
      'cohort.round': 2,
      'cohort.exchange.agreed': true,
      'cohort.attribute.classes': ['biomarker', 'diagnosis'],
    });
    span.end();
    await recorder.flush();

    const [entry] = await recorder.store.readReceipts();
    await recorder.store.close();
    if (entry === undefined) throw new Error('the store kept no receipt');
    const receipt = decodeReceipt(entry.payload);

    expect(receipt.name).toBe(SPAN.handshakeOutcome);
    expect(receipt.spanId).toBe(spanIdOf(entry.payload));
    expect(receipt.error).toBe(false);
    // The prefix is off and nothing else moved: these are the keys the emitters
    // name their attributes by and the keys a projection reads them under.
    expect(receipt.attributes).toEqual({
      outcome: 'ADMITTED',
      'peer.hostname': 'lab-a.swarm.superprotocol.dev',
      round: 2,
      'exchange.agreed': true,
      'attribute.classes': ['biomarker', 'diagnosis'],
    });
    // When the step happened, which is what dates a row and orders a rail.
    expect(receipt.at.getTime()).toBeGreaterThanOrEqual(before - 1);
    expect(receipt.at.getTime()).toBeLessThanOrEqual(Date.now() + 1);
  });

  it('reports the OTLP error status, which a refusal is not', async () => {
    const { recorder } = await startSession('session-decode-error');
    const failed = recorder.tracer.startSpan(SPAN.psiRun);
    failed.setStatus({ code: 2 });
    failed.end();
    const refused = recorder.tracer.startSpan(SPAN.handshakeOutcome);
    refused.setAttribute('cohort.outcome', 'DECLINED');
    refused.end();
    await recorder.flush();

    const entries = await recorder.store.readReceipts();
    await recorder.store.close();
    const decoded = entries.map((entry) => decodeReceipt(entry.payload));

    expect(decoded.find((receipt) => receipt.name === SPAN.psiRun)?.error).toBe(true);
    // A decision this node took against a peer is a normal outcome: the status
    // stays unset, and only a step that itself failed is an error.
    expect(decoded.find((receipt) => receipt.name === SPAN.handshakeOutcome)?.error).toBe(false);
  });

  /**
   * A payload whose fields are not what OTLP says they are — a hand-edited bundle,
   * or a journal line from something that is not this application.
   *
   * It is decoded to an empty receipt rather than raised over: the caller is a
   * start re-opening its own stores, and one unreadable line must not be the
   * reason an organization does not come up. What such a line cannot do is
   * *become* a fact — every field it lacks comes back absent.
   */
  it('answers an unreadable payload with empty fields and the epoch', () => {
    const receipt = decodeReceipt({
      resource: {},
      scope: {},
      span: { spanId: 7, attributes: 'not a list', startTimeUnixNano: 'not-a-number' },
    });

    expect(receipt).toEqual({ spanId: '', name: '', attributes: {}, at: new Date(0), error: false });
  });
});
