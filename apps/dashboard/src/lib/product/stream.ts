import type { ConsoleBoundary, SessionReceiptView, SessionSummaryView, VerifyRun } from '@cohort-agent/schemas';

import type { BoardState } from '@/lib/session';
import { type StreamSubscriptionOptions, subscribeToStream } from '@/lib/stream';

/**
 * Everything the product surface renders, as one read of this node.
 *
 * The session is the one document that decides whether there is a screen at all;
 * the rest are each present or absent on their own. An absent one is not an
 * error — a node with no verify run has no verdict to draw, a node before its
 * first receipt has an empty rail — and each screen renders its own absence
 * rather than the whole surface going dark (`docs/node-contract.md`).
 */
export interface ProductState {
  /** The session, composed exactly as the audit board composes it (SUP-1249). */
  board: BoardState;
  /** One entry per receipt this node wrote, in the order it wrote them. */
  receipts: SessionReceiptView[];
  /** The signed boundary: the sentence's slots and the Cedar behind them. */
  boundary?: ConsoleBoundary;
  /** The sessions this organization took part in, newest first as served. */
  sessions: SessionSummaryView[];
  /** The last `verify` over this session, when one has run. */
  verify?: VerifyRun;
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
