'use client';

import { useEffect } from 'react';

/**
 * Bring the element a link's fragment named into view, once the node's answer has
 * drawn it (SUP-1387).
 *
 * A browser scrolls to `#peers` when the page loads with that element in it. Every
 * live screen here is drawn from a subscription instead: at load the console is a
 * waiting pane, the element arrives with the first state, and nothing scrolls —
 * so the Overview's `IETF RATS` row, labelled *Peers*, landed the reader at the
 * top of the boundary with the peer table below the fold. A label that names
 * something the reader then has to look for is a label the page does not keep.
 *
 * Once per arrival, and never again: `ready` goes true when there is a document
 * to draw, and a second scroll on a later tick would move a reader who has since
 * scrolled somewhere else. The hash is read from `window.location` rather than
 * from the router because it is not a route — nothing re-renders on it — and the
 * element is looked up by id, so a fragment that names nothing on this page does
 * nothing at all.
 */
export function useHashTarget(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    const id = window.location.hash.slice(1);
    if (id === '') return;
    // The pane each of these screens scrolls is a container, not the document, so
    // `scrollIntoView` is what moves the right thing; `scroll-mt-*` on the target
    // is what keeps its heading off the top edge.
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, [ready]);
}
