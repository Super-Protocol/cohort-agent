import type { NodeReceiptSpan, NodeReceipts } from '../receipts/receipts.port.js';
import { RecordingReceipts } from './recording-receipts.js';

/**
 * The real signing transport, with every span also kept in memory.
 *
 * The suites assert on span attributes, and a suite that checks a receipt bundle needs those same
 * spans signed into the store — so this is both: `emit` goes to the production `TracerReceipts`
 * and the span id it returns is the one recorded here, so a message that cites a span id cites the
 * signed span rather than a counter.
 *
 * `flushes` is the real transport's business and stays 0 here; a suite that counts flushes wants
 * the plain {@link RecordingReceipts}, which is what `Cohort` binds unless a suite asks for signed
 * receipts.
 */
export class SigningRecordingReceipts extends RecordingReceipts {
  constructor(private readonly sink: NodeReceipts) {
    super();
  }

  override emit(span: NodeReceiptSpan): string {
    const spanId = this.sink.emit(span);
    this.spans.push({ ...span, spanId });
    return spanId;
  }

  override flush(): Promise<void> {
    return this.sink.flush();
  }
}
