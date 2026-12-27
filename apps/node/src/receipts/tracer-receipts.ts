import { prefixedAttributes, type ReceiptSpanName } from '@cohort-agent/peer-attestation';
import type { ReceiptRecorder } from '@cohort-agent/receipts';
import { SpanStatusCode } from '@opentelemetry/api';

import type { NodeReceiptSpan, NodeReceipts } from './receipts.port.js';

/**
 * The node's receipts, over SUP-1244's signing recorder (ADR-006).
 *
 * A span is started and ended in the same call because every receipt this
 * application writes is a statement about a step that has already happened, not
 * a measurement of one in progress. The signing span processor behind the tracer
 * queues it and `flush` drains that queue.
 *
 * The `cohort.` prefix is applied by `prefixedAttributes` from
 * `@cohort-agent/peer-attestation`, the same function the gate uses, so the two
 * containers of one Pod cannot disagree about how an attribute is spelled.
 */
export class TracerReceipts implements NodeReceipts {
  constructor(private readonly recorder: ReceiptRecorder) {}

  emit(span: NodeReceiptSpan): void {
    const started = this.recorder.tracer.startSpan(span.name, {
      attributes: prefixedAttributes({
        // `prefixedAttributes` reads nothing but the attributes; the name is
        // part of its parameter only because it takes a whole span.
        name: span.name as ReceiptSpanName,
        attributes: { ...span.attributes },
      }),
    });
    if (span.status === 'error') started.setStatus({ code: SpanStatusCode.ERROR });
    started.end();
  }

  async storeMessage(hash: string, payload: unknown): Promise<void> {
    await this.recorder.store.putMessage(hash, payload);
  }

  async flush(): Promise<void> {
    await this.recorder.flush();
  }
}
