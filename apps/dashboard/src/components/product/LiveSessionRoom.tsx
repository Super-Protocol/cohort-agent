'use client';

import { SessionRoom } from '@/components/room/SessionRoom';
import { product } from '@/copy/product';
import { elapsedOf, sessionSubtitleOf } from '@/lib/product/compose';
import { actIdOf, partiesOf, sessionEventsOf } from '@/lib/room';
import { ProductUnavailable } from './ProductUnavailable';
import { useProduct } from './useProduct';

/**
 * The Session Room, subscribed to this node (SUP-1312).
 *
 * Three states and no fourth: nothing yet, unreachable, or the session the node
 * is actually in. Nothing in here advances the screen — there is no timer, no
 * scene index and no local state at all. The act is derived from what the node
 * has done, the rail is folded out of the receipts it has written, and the clock
 * is the difference between two of its own timestamps rather than the browser's.
 *
 * The title is what the application does and the subtitle is three facts the node
 * served; the study's own name stays inside the sponsor's perimeter, where it is.
 */
export function LiveSessionRoom({ source }: { source?: string }) {
  const read = useProduct(source);

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, receipts } = read.product;
  /* The stream is already the rail's own shape: one entry per receipt, the span
     name verbatim and the four attributes a sentence may interpolate. */
  const events = sessionEventsOf(receipts, actIdOf(board.act));

  return (
    <SessionRoom
      board={board}
      events={events}
      title={product.room.sessionTitle}
      subtitle={sessionSubtitleOf(board, partiesOf(board).length)}
      elapsed={elapsedOf(board)}
      /* A session is running until it has produced the answer it was opened for. */
      running={board.result === undefined}
      onReceipts={() => {
        window.location.href = '/receipts';
      }}
      onVerify={() => {
        window.location.href = '/receipts';
      }}
    />
  );
}
