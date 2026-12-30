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
 * Two sources, and the split is the contract's: the **stream** is the list of
 * receipts and their order, and the **published bundle** is where each one's
 * attributes and duration come from — the attributes on this screen have to be
 * the signed bytes a reader can re-hash.
 *
 * The verdict is the `verify` report this deployment was handed, and the panel
 * says so. The dashboard does not run `verify`: a verdict computed by a container
 * that shares a Pod with the node that wrote the receipts would make the sentence
 * under it false, and `apps/verify` is the only package allowed to carry the
 * BUSL-1.1 attestation code (`src/server/verify-report.ts`). Until a report
 * arrives the banner says there is none, and the receipts are shown either way.
 */
export function LiveReceipts({ source }: { source?: string }) {
  const read = useProduct(source);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, receipts, spans, verify } = read.product;
  const self = board.perimeter?.nodeName ?? board.organizations[0]?.name ?? '';
  const groups = receiptGroupsOf(receipts, { self, peers: board.peers, spans });
  /* The first receipt until a reader picks one: the third column is the point of
     the screen, and an empty one on arrival would hide it. */
  const selected = selectedId ?? groups[0]?.spans[0]?.id ?? '';

  return (
    <ReceiptsScreen
      {...(verify === undefined
        ? {}
        : {
            verdict: verify.verdict,
            anchor: verify.anchor,
            anchorNote: fill(product.receipts.anchorNote, {
              receipts: verify.counts.receipts,
              nodes: verify.counts.nodes,
              opened: board.header.startedAt.slice(11, 16),
            }),
            pinnedNote: product.receipts.ranElsewhere,
          })}
      checks={verify === undefined ? [] : verifyChecksOf(verify.checks)}
      groups={groups}
      selectedId={selected}
      onSelect={setSelectedId}
      {...(verify === undefined || verify.transcript.length === 0 ? {} : { transcriptHref: '/receipts/transcript' })}
      /* These receipts came out of this node's own session, and the Session Room
         is that session — the same `/` the sessions row opens (SUP-1344). One
         process is one session today; a deployment holding receipts for a
         session it has no room for would pass nothing and get no link. */
      sessionHref="/"
      rerunNote={product.receipts.rerunNote}
      downloadNote={product.receipts.downloadNote}
    />
  );
}
