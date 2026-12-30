'use client';

import { useState } from 'react';

import { LoadReport } from '@/components/receipts/LoadReport';
import { ReceiptsScreen } from '@/components/receipts/ReceiptsScreen';
import { product } from '@/copy/product';
import { fill, plural, receiptGroupsOf, verifyChecksOf, verifyClaimOf } from '@/lib/product/compose';
import { ProductUnavailable } from './ProductUnavailable';
import { useLoadedReport } from './useLoadedReport';
import { useProduct } from './useProduct';

/**
 * Receipts and Verify, subscribed to this node (SUP-1312).
 *
 * Two sources, and the split is the contract's: the **stream** is the list of
 * receipts and their order, and the **published bundle** is where each one's
 * attributes and duration come from — the attributes on this screen have to be
 * the signed bytes a reader can re-hash.
 *
 * The dashboard does not run `verify`: a verdict computed by a container that
 * shares a Pod with the node that wrote the receipts would make the sentence under
 * it false, and `apps/verify` is the only package allowed to carry the BUSL-1.1
 * attestation code (`src/lib/verify-report.ts`). So the verdict is a report from a
 * run **outside** this deployment, and it reaches the screen two ways: the file or
 * URL the chart handed the container, or — since SUP-1355 — one a reader loaded
 * into this browser. The loaded one wins where both exist, because it is the one
 * somebody on this screen chose.
 *
 * Until either arrives the banner says what the session is doing rather than that
 * nothing has happened: a running session with its receipt count, or a finished one
 * with the action that turns it into a verdict. The receipts are shown either way,
 * with grey seals, because a node writing a receipt is a claim.
 */
export function LiveReceipts({ source }: { source?: string }) {
  const read = useProduct(source);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /* Before the first read there is no session to check a report against, so the
     hook holds one and renders none. Hooks run on every path. */
  const live = read !== null && !('unavailable' in read) ? read.product : null;
  const loaded = useLoadedReport(
    live === null
      ? null
      : {
          sessionId: live.board.header.sessionId,
          participants: live.participants,
          startedAt: live.bundleStartedAt,
        },
  );

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { board, receipts, spans } = read.product;
  const verify = loaded.report ?? read.product.verify;
  const self = board.perimeter?.nodeName ?? board.organizations[0]?.name ?? '';
  const groups = receiptGroupsOf(receipts, { self, peers: board.peers, spans });
  /* The first receipt until a reader picks one: the third column is the point of
     the screen, and an empty one on arrival would hide it. */
  const selected = selectedId ?? groups[0]?.spans[0]?.id ?? '';

  return (
    <ReceiptsScreen
      {...(verify === undefined
        ? {
            claim: verifyClaimOf(
              receipts.length,
              read.product.sessions,
              board.header.sessionId,
              board.header.startedAt,
            ),
          }
        : {
            verdict: verify.verdict,
            anchor: verify.anchor,
            anchorNote: fill(product.receipts.anchorNote, {
              receipts: plural(verify.counts.receipts, 'receipt'),
              nodes: plural(verify.counts.nodes, 'node'),
              opened: board.header.startedAt.slice(11, 16),
            }),
            pinnedNote: loaded.report === null ? product.receipts.ranElsewhere : product.receipts.load.loaded,
          })}
      load={
        <LoadReport
          session={{
            sessionId: board.header.sessionId,
            participants: read.product.participants,
            startedAt: read.product.bundleStartedAt,
          }}
          loaded={loaded.report !== null}
          onLoad={loaded.load}
          onClear={loaded.clear}
        />
      }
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
