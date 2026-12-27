import type { SessionProjection } from '../session/session-projection.service.js';
import type { NodeReceiptSpan, NodeReceipts } from './receipts.port.js';

/**
 * The receipts transport, with the session projection reading over its shoulder.
 *
 * The dashboard renders what the receipts say, so the projection is fed from the
 * same call that writes them rather than from a second code path: there is no
 * way to put a value on the screen without having written the receipt for it,
 * and no way to write one the screen will not see. Every emitter in the node —
 * the handshake services, the boundary engine and the peer verifier, which all
 * receive this object as their receipt port — therefore reaches the projection
 * without knowing it exists.
 *
 * It adds nothing to the receipt itself: the span goes to the inner transport
 * unchanged, and the span id it returns is the inner transport's.
 */
export class TappedReceipts implements NodeReceipts {
  constructor(
    private readonly inner: NodeReceipts,
    private readonly projection: SessionProjection,
    private readonly now: () => Date = () => new Date(),
  ) {}

  emit(span: NodeReceiptSpan): string {
    const spanId = this.inner.emit(span);
    this.projection.observe(span, spanId, this.now());
    return spanId;
  }

  flush(): Promise<void> {
    return this.inner.flush();
  }
}
