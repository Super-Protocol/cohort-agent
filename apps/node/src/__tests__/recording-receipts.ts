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
export class RecordingReceipts implements NodeReceipts {
  readonly spans: NodeReceiptSpan[] = [];
  /** Messages the egress gateway allowed, by `message.hash`, as a bundle would hold them. */
  readonly messages = new Map<string, unknown>();
  #flushes = 0;

  emit(span: NodeReceiptSpan): void {
    this.spans.push(span);
  }

  async storeMessage(hash: string, payload: unknown): Promise<void> {
    this.messages.set(hash, payload);
  }

  async flush(): Promise<void> {
    this.#flushes += 1;
  }

  named(name: NodeReceiptSpan['name']): NodeReceiptSpan[] {
    return this.spans.filter((span) => span.name === name);
  }

  get flushes(): number {
    return this.#flushes;
  }
}
