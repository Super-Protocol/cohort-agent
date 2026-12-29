'use client';

import { OrganizationConsole } from '@/components/console/OrganizationConsole';
import { product } from '@/copy/product';
import { boundarySlotsOf, lastRequestsOf, sessionSummariesOf } from '@/lib/product/compose';
import { ProductUnavailable } from './ProductUnavailable';
import { useProduct } from './useProduct';

/**
 * The Organization Console, subscribed to this node (SUP-1312).
 *
 * The boundary page and the sessions list are one screen with two views, and
 * both are read-only. There is no write path in the node and this does not draw
 * one: a boundary change is a newly signed policy set the privacy officer
 * produces, so the sentence is rendered as the signed set gave it and the two
 * actions that would write say where the writing happens.
 *
 * The organization is this node's own card off the board — the one whose
 * perimeter the session document describes — because a console is a screen about
 * the organization running it and nothing else.
 */
export function LiveConsole({ view = 'boundary', source }: { view?: 'boundary' | 'sessions'; source?: string }) {
  const read = useProduct(source);

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, boundary, sessions, receipts } = read.product;
  /* The node's own pack, not a card about it: a console is a screen about the
     organization running it, and that organization is known from the first
     moment of a session rather than from the first peer that verifies it. */
  const organization = board.self ?? board.organizations.find((node) => node.name === board.perimeter?.nodeName);
  if (organization === undefined) return <ProductUnavailable reason="unreachable" />;

  return (
    <OrganizationConsole
      organization={organization}
      slots={boundary === undefined ? [] : boundarySlotsOf(boundary.slots)}
      source={boundary?.cedarSource ?? ''}
      peers={board.peers}
      requests={lastRequestsOf(receipts)}
      sessions={sessionSummariesOf(sessions)}
      view={view}
      hrefs={{ home: '/', sessions: '/sessions', boundary: '/console', receipts: '/receipts' }}
      editable={false}
      proposeNote={product.console.proposeNote}
      downloadNote={product.console.downloadNote}
    />
  );
}
