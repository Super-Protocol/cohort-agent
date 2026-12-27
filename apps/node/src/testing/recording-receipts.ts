import type { NodeReceiptSpan, NodeReceipts } from '../receipts/receipts.port.js';

/**
 * The receipts transport the suites assert on.
 *
 * Only the **transport** stands in: the span names and the attributes are the
 * ones the production recorder writes, because the code that emits them is the
 * same code. SUP-1244's signing span processor is what a deployment binds
 * (`ReceiptsModule`), and nothing in this class signs anything, which is why it
 * is a test file and not a second implementation in the package.
 */
export interface RecordedSpan extends NodeReceiptSpan {
  /** The id the receipt was written under; what a message cites in its provenance. */
  readonly spanId: string;
}

export class RecordingReceipts implements NodeReceipts {
  readonly spans: RecordedSpan[] = [];
  #flushes = 0;

  emit(span: NodeReceiptSpan): string {
    // Shaped like a real span id so a message that cites it still matches the published schema.
    const spanId = (this.spans.length + 1).toString(16).padStart(16, '0');
    this.spans.push({ ...span, spanId });
    return spanId;
  }

  async flush(): Promise<void> {
    this.#flushes += 1;
  }

  named(name: NodeReceiptSpan['name']): RecordedSpan[] {
    return this.spans.filter((span) => span.name === name);
  }

  get flushes(): number {
    return this.#flushes;
  }
}
