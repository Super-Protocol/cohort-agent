import type { Unavailable } from '@/lib/product/stream';
import type { BoardState } from '@/lib/session';
import {
  STREAM_RETRY_DELAYS_MS,
  type StreamConnection,
  type StreamSubscriptionOptions,
  subscribeToStream,
} from '@/lib/stream';

/**
 * One state of the stream: a board, or the reason there is none.
 *
 * `unavailable` is a real answer and the one the design depends on: the node did
 * not answer, or answered something that is not a session, so the board renders
 * the absence instead of the last state it had. Nothing is cached between
 * reads — a dashboard that kept a copy would keep showing a node that went away,
 * which is the one thing a screen making verifiable claims must not do.
 */
export type BoardRead = { board: BoardState } | { unavailable: Unavailable };

/** @deprecated the name the board was written against; `StreamConnection` now. */
export type BoardStreamConnection = StreamConnection;

export type BoardSubscriptionOptions = Omit<StreamSubscriptionOptions<BoardRead>, 'unreachable'>;

/** @see STREAM_RETRY_DELAYS_MS — the board's retry is every screen's retry. */
export const BOARD_RETRY_DELAYS_MS = STREAM_RETRY_DELAYS_MS;

/**
 * Subscribes to the board stream and keeps the subscription alive.
 *
 * The subscription itself is `subscribeToStream`, shared with the product
 * surface; what is board-specific is only what the screen renders when the node
 * did not answer.
 *
 * @returns the unsubscribe: cancels any pending retry and closes the connection.
 */
export function subscribeToBoard(options: BoardSubscriptionOptions): () => void {
  return subscribeToStream<BoardRead>({ ...options, unreachable: { unavailable: 'unreachable' } });
}
