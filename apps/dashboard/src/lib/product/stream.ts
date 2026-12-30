import type { ConsoleBoundary, ConsolePeers, SessionReceipt, SessionSummary } from '@cohort-agent/schemas';
import type { BoardState } from '@/lib/session';
import { type StreamSubscriptionOptions, subscribeToStream } from '@/lib/stream';
import type { BundleSpan } from '@/server/bundle';
import type { VerifyReportRead } from '@/server/verify-report';

/**
 * Everything the product surface renders, as one read of this node.
 *
 * Five documents from the node (`docs/product-surface-contract.md`), the session
 * bundle it publishes, and the verify report the chart handed this container.
 * The session is the one that decides whether there is a screen at all; the rest
 * are each present or absent on their own, and each screen renders its own
 * absence rather than the whole surface going dark.
 */
export interface ProductState {
  /** The session, composed exactly as the audit board composes it (SUP-1249). */
  board: BoardState;
  /** One entry per receipt this node wrote, in the order it wrote them. */
  receipts: SessionReceipt[];
  /** The signed boundary: the sentence's slots and the Cedar files behind them. */
  boundary?: ConsoleBoundary;
  /** The peers the officer approved, and what this node observed of each. */
  peers?: ConsolePeers;
  /** The sessions this organization took part in. */
  sessions: SessionSummary[];
  /**
   * The spans of the published bundle, for the attributes and durations the
   * receipts view renders verbatim. Empty when the node publishes no bundle.
   */
  spans: BundleSpan[];
  /** The last `verify` over this session, when one has been handed to this deployment. */
  verify?: VerifyReportRead;
}

/**
 * One state of the product stream, or the reason there is none.
 *
 * The same rule as the board's `BoardRead`: nothing is cached between reads, so
 * a node that goes away takes its screen with it rather than leaving the last
 * state up.
 */
export type ProductRead = { product: ProductState } | { unavailable: 'unreachable' };

export type ProductSubscriptionOptions = Omit<StreamSubscriptionOptions<ProductRead>, 'unreachable'>;

/**
 * Subscribes to the product stream and keeps the subscription alive.
 *
 * @returns the unsubscribe: cancels any pending retry and closes the connection.
 */
export function subscribeToProduct(options: ProductSubscriptionOptions): () => void {
  return subscribeToStream<ProductRead>({ ...options, unreachable: { unavailable: 'unreachable' } });
}
