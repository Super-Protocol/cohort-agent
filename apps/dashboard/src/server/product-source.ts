import {
  consoleBoundarySchema,
  consolePeersSchema,
  sessionListSchema,
  sessionReceiptStreamSchema,
} from '@cohort-agent/schemas';

import type { ProductRead, ProductState } from '@/lib/product/stream';
import { readBundle } from './bundle';
import type { DashboardConfig } from './config';
import { readBoard, readDocument } from './node-source';
import { readVerifyReport } from './verify-report';

/**
 * One read of the product surface, from this organization's own node.
 *
 * Five documents of `docs/product-surface-contract.md`, the bundle the node
 * publishes, and the verify report this deployment was handed — all read on the
 * server, where the chart put the node's addresses, and all on one tick, because
 * a rail a second ahead of the perimeter it belongs to would be two answers to
 * one question.
 *
 * **Each document stands on its own.** The session decides whether there is
 * anything to render at all: without it the node has no session and the screen
 * says so. Every other read that comes back empty is rendered as an absence of
 * that one thing — an empty rail, a console with no sentence, a receipts view
 * with no verdict — and never as an unreachable node.
 */
export async function readProduct(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
  accessToken?: string,
): Promise<ProductRead> {
  const board = await readBoard(config, fetcher, accessToken);
  if ('unavailable' in board) return board;

  const [receipts, boundary, peers, sessions, bundle, verify] = await Promise.all([
    readDocument(
      new URL('/internal/session/receipts', config.nodeUrl),
      sessionReceiptStreamSchema.parse.bind(sessionReceiptStreamSchema),
      config,
      fetcher,
      accessToken,
    ),
    readDocument(
      new URL('/internal/console/boundary', config.nodeUrl),
      consoleBoundarySchema.parse.bind(consoleBoundarySchema),
      config,
      fetcher,
      accessToken,
    ),
    readDocument(
      new URL('/internal/console/peers', config.nodeUrl),
      consolePeersSchema.parse.bind(consolePeersSchema),
      config,
      fetcher,
      accessToken,
    ),
    readDocument(
      new URL('/internal/console/sessions', config.nodeUrl),
      sessionListSchema.parse.bind(sessionListSchema),
      config,
      fetcher,
      accessToken,
    ),
    readBundle(config, fetcher),
    readVerifyReport(config, fetcher),
  ]);

  const state: ProductState = {
    board: board.board,
    receipts: receipts?.receipts ?? [],
    ...(boundary === null ? {} : { boundary }),
    ...(peers === null ? {} : { peers }),
    sessions: sessions?.sessions ?? [],
    spans: bundle?.spans ?? [],
    participants: bundle?.participants ?? [],
    bundleStartedAt: bundle?.startedAt ?? '',
    /* A verdict is about one bundle, and a bundle is one session. A report
       handed to this container that describes another session is dropped rather
       than rendered beside this one's receipts: the Receipts screen would
       otherwise put somebody else's VERIFIED over this node's session.

       The session id and nothing else, where a report a *reader* loads in the
       browser is held to three facts (`src/lib/verify-report.ts`). The asymmetry
       is the trust: an operator who puts a report in this chart is vouching for
       it, and the recording stand mounts a verdict over the recorded `s-cohort`
       onto a live session of that name — a different run, which the browser path
       refuses and should (`e2e/screens-whole.spec.ts`). Nobody vouches for a file
       a reader picked, so the browser checks what it can. */
    ...(verify === null || verify.sessionId !== board.board.header.sessionId ? {} : { verify }),
  };
  return { product: state };
}
