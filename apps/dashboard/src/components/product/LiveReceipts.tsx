'use client';

import { useState } from 'react';

import { ReceiptsScreen } from '@/components/receipts/ReceiptsScreen';
import { product } from '@/copy/product';
import { fill, receiptGroupsOf, verifyChecksOf } from '@/lib/product/compose';
import { ProductUnavailable } from './ProductUnavailable';
import { useProduct } from './useProduct';

/**
 * Receipts and Verify, subscribed to this node (SUP-1312).
 *
 * The receipts are this node's own, grouped by act and rendered one row per
 * receipt — the whole list, which is this screen's job, as against the rail's
 * window onto the end of the session.
 *
 * The verdict is drawn only when a `verify` run exists. Until then the banner
 * says so: verify runs on a machine that was not part of the session, which is
 * what its verdict is worth anything *for*, and a screen that invented one would
 * be the one surface in this application asserting something no receipt backs.
 */
export function LiveReceipts({ source }: { source?: string }) {
  const read = useProduct(source);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, receipts, verify } = read.product;
  const self = board.perimeter?.nodeName ?? board.organizations[0]?.name ?? '';
  const groups = receiptGroupsOf(receipts, { self, peers: board.peers });
  /* The first receipt until a reader picks one: the third column is the point of
     the screen, and an empty one on arrival would hide it. */
  const selected = selectedId ?? groups[0]?.spans[0]?.id ?? '';

  return (
    <ReceiptsScreen
      {...(verify === undefined
        ? {}
        : {
            verdict: verify.verdict,
            anchor: verify.anchor.digest,
            anchorNote: fill(product.receipts.anchorNote, {
              receipts: verify.counts.receipts,
              nodes: verify.counts.nodes,
              opened: board.header.startedAt.slice(11, 16),
            }),
            pinnedNote:
              verify.anchor.pinnedAt === undefined
                ? product.receipts.anchorUnpinned
                : fill(product.receipts.anchorPinned, { pinned: verify.anchor.pinnedAt.slice(0, 10) }),
          })}
      checks={verify === undefined ? [] : verifyChecksOf(verify.checks)}
      groups={groups}
      selectedId={selected}
      onSelect={setSelectedId}
      {...(verify === undefined || verify.transcript.length === 0 ? {} : { transcriptHref: '/receipts/transcript' })}
      rerunNote={product.receipts.rerunNote}
      downloadNote={product.receipts.downloadNote}
    />
  );
}
