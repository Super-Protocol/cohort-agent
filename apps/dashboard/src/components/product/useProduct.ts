'use client';

import { useEffect, useState } from 'react';

import { type ProductRead, subscribeToProduct } from '@/lib/product/stream';

/**
 * This node's product state, for as long as the screen is open.
 *
 * `null` is "nothing yet" — the first read has not arrived — and is a different
 * state from `unavailable`, which is the node having failed to answer. Neither is
 * ever a stale state: nothing is kept across a drop, so a node that goes away
 * takes its screen with it instead of leaving the last one up (SUP-1294).
 *
 * The subscription is shared by every product screen, which is why there is one
 * stream and not one per screen: the Session Room, the console and the receipts
 * view read the same five documents on the same tick, and a rail a second ahead
 * of the perimeter it belongs to would be two answers to one question.
 */
export function useProduct(source = '/api/product'): ProductRead | null {
  const [read, setRead] = useState<ProductRead | null>(null);
  useEffect(() => subscribeToProduct({ source, open: (url) => new EventSource(url), onRead: setRead }), [source]);
  return read;
}
