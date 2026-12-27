import {
  type NodeSessionState,
  nodeSessionSchema,
  type PublicNodeStatus,
  publicNodeStatusSchema,
} from '@cohort-agent/schemas';

import { type BoardSources, composeBoard } from '@/lib/board/compose';
import type { BoardState } from '@/lib/session';
import type { DashboardConfig } from './config';

/**
 * One read of the board, from the nodes themselves.
 *
 * `null` is a real answer and the one the design depends on: the node did not
 * answer, or answered something that is not a session, so the board renders
 * "unreachable" instead of the last state it had. Nothing is cached between
 * reads — a dashboard that kept a copy would keep showing a node that went away,
 * which is the one thing a screen making verifiable claims must not do.
 */
export type BoardRead = { board: BoardState } | { unavailable: 'unreachable' };

/**
 * Reads this node's session and the other organizations' public status pages.
 *
 * Every document is parsed against the published schema before it is used, the
 * peers' as strictly as the node's own: a peer's status page is a document from
 * another organization, and nothing on this screen may depend on it being
 * well-formed. A peer that cannot be read is left out, and its card with it —
 * the board shows the organizations it could actually read.
 */
export async function readBoard(config: DashboardConfig, fetcher: typeof fetch = fetch): Promise<BoardRead> {
  const own = await readDocument(
    new URL('/internal/session', config.nodeUrl),
    nodeSessionSchema.parse.bind(nodeSessionSchema),
    config,
    fetcher,
  );
  if (own === null) return { unavailable: 'unreachable' };

  // The other half of this organization's own verdicts: what its gate verified
  // about the callers that reached it. The node cannot have them, because a
  // blocked caller never reaches the node.
  const ownGate = await readDocument(
    new URL('/public/status', config.gateUrl),
    publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
    config,
    fetcher,
  );
  const inbound = (ownGate?.peerVerdicts ?? []).filter((verdict) => verdict.direction === 'inbound');
  const withInbound: NodeSessionState = { ...own, peerVerdicts: [...own.peerVerdicts, ...inbound] };

  const peers: PublicNodeStatus[] = [];
  for (const url of config.peerStatusUrls) {
    const peer = await readDocument(
      new URL(url),
      publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
      config,
      fetcher,
    );
    if (peer !== null) peers.push(peer);
  }

  const sources: BoardSources = { own: withInbound, peers, order: config.order };
  return { board: composeBoard(sources) };
}

async function readDocument<T>(
  url: URL,
  parse: (value: unknown) => T,
  config: DashboardConfig,
  fetcher: typeof fetch,
): Promise<T | null> {
  try {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
      cache: 'no-store',
    });
    // 503 is the node saying it has no session yet, which is not an error and not
    // a state to retry out of: there is nothing to render until it has one.
    if (!response.ok) return null;
    return parse(await response.json());
  } catch {
    return null;
  }
}

export type { NodeSessionState, PublicNodeStatus };
