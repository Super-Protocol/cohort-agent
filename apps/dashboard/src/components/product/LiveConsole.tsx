'use client';

import { OrganizationConsole } from '@/components/console/OrganizationConsole';
import { product } from '@/copy/product';
import { boundarySlotsOf, peerRowsOf, peerRowsOfBoard, sessionSummariesOf } from '@/lib/product/compose';
import { ProductUnavailable } from './ProductUnavailable';
import { useHashTarget } from './useHashTarget';
import { useProduct } from './useProduct';

/**
 * The Organization Console, subscribed to this node (SUP-1312).
 *
 * The boundary page and the sessions list are one screen with two views, and
 * both are read-only. The node's own write path over a boundary records a
 * *proposal* and applies nothing — the boundary is a Cedar set under a privacy
 * officer's signature — so the console renders the signed set and names where a
 * change is made rather than offering to make one here.
 *
 * The organization is this node's own pack, not a card about it: a console is a
 * screen about the organization running it, and that organization is known from
 * the first moment of a session rather than from the first peer that verifies it.
 */
export function LiveConsole({ view = 'boundary', source }: { view?: 'boundary' | 'sessions'; source?: string }) {
  const read = useProduct(source);
  /* `/console#peers` is where the Overview's `IETF RATS` row goes, and this
     screen is drawn from a subscription: the peer table does not exist at load,
     so nothing scrolls to it unless something scrolls once the state arrives. */
  useHashTarget(read !== null && !('unavailable' in read));

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, boundary, peers, sessions, verify } = read.product;
  const organization = board.self ?? board.organizations.find((node) => node.name === board.perimeter?.nodeName);
  if (organization === undefined) return <ProductUnavailable reason="unreachable" />;

  return (
    <OrganizationConsole
      organization={organization}
      slots={boundary === undefined ? [] : boundarySlotsOf(boundary.slots)}
      source={boundary?.source ?? []}
      /* The pack's peers when the console document is served, and the ones this
         node has handshaken when it is not: less than the pack's list, and still
         only what the node knows. */
      peers={peers === undefined ? peerRowsOfBoard(board.peers) : peerRowsOf(peers.peers)}
      sessions={sessionSummariesOf(sessions, verify)}
      /* The Session Room is this node's own session, so that is the one row the
         list can open. One process is one session today; a row for any other
         session this node ever holds stays a row rather than a link to the
         wrong one (SUP-1344). */
      sessionHrefs={{ [board.header.sessionId]: '/' }}
      view={view}
      hrefs={{ home: '/', sessions: '/sessions', boundary: '/console', receipts: '/receipts' }}
      editable={false}
      proposeNote={product.console.proposeNote}
      downloadNote={product.console.downloadNote}
    />
  );
}
