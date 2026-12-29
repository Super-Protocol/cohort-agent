import {
  consoleBoundarySchema,
  consoleSessionsSchema,
  sessionReceiptsSchema,
  verifyRunSchema,
} from '@cohort-agent/schemas';

import type { ProductRead, ProductState } from '@/lib/product/stream';
import type { DashboardConfig } from './config';
import { readBoard, readDocument } from './node-source';

/**
 * One read of the product surface, from this organization's own node.
 *
 * The Session Room, the console and the receipts view are four documents beyond
 * the session the audit board already reads, and all five are read here on the
 * server — the node addresses stay where the chart put them, which is the same
 * reason `/api/board` exists (SUP-1249).
 *
 * **Each document stands on its own.** The session is the one that decides
 * whether there is anything to render at all: without it the node has no session
 * and the screen says so. Every other read that comes back empty is rendered as
 * an absence of that one thing — an empty rail, a console with no sentence, a
 * receipts view with no verdict — and never as an unreachable node. That is what
 * lets this frontend be deployed against a node that has not yet grown the
 * routes SUP-1313 adds (`docs/node-contract.md`).
 */
export async function readProduct(config: DashboardConfig, fetcher: typeof fetch = fetch): Promise<ProductRead> {
  const board = await readBoard(config, fetcher);
  if ('unavailable' in board) return board;

  const [receipts, boundary, sessions, verify] = await Promise.all([
    readDocument(
      new URL('/internal/session/receipts', config.nodeUrl),
      sessionReceiptsSchema.parse.bind(sessionReceiptsSchema),
      config,
      fetcher,
    ),
    readDocument(
      new URL('/internal/console/boundary', config.nodeUrl),
      consoleBoundarySchema.parse.bind(consoleBoundarySchema),
      config,
      fetcher,
    ),
    readDocument(
      new URL('/internal/console/sessions', config.nodeUrl),
      consoleSessionsSchema.parse.bind(consoleSessionsSchema),
      config,
      fetcher,
    ),
    readDocument(
      new URL('/internal/session/verify', config.nodeUrl),
      verifyRunSchema.parse.bind(verifyRunSchema),
      config,
      fetcher,
    ),
  ]);

  const state: ProductState = {
    board: board.board,
    receipts: receipts?.receipts ?? [],
    ...(boundary === null ? {} : { boundary }),
    sessions: sessions?.sessions ?? [],
    ...(verify === null ? {} : { verify }),
  };
  return { product: state };
}
