import { type NodeFacts, nodeFactsSchema } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { readDocument } from './node-source';

/**
 * `GET /internal/console/facts`, read with the session's own access token.
 *
 * What this node is running of each open standard (ADR-010 §9) — the document
 * behind the Overview's "Standards in this node" table. Read on the server, where
 * the chart put the node's address, and parsed against the published schema before
 * a single row is drawn: the claim of that table is that every value on it came
 * out of this node, and a document that does not match the contract is not that.
 *
 * `null` where the node did not answer, which the page renders as an absence of
 * the table and not as a broken deployment. A 401 or 403 is **not** `null` — it is
 * `NodeRefused`, thrown, because the answer to a refused token is a screen in
 * front of the door (`readWhoAmI` keeps the same split).
 */
export async function readNodeFacts(
  config: DashboardConfig,
  accessToken?: string,
  fetcher: typeof fetch = fetch,
): Promise<NodeFacts | null> {
  return await readDocument(
    new URL('/internal/console/facts', config.nodeUrl),
    nodeFactsSchema.parse.bind(nodeFactsSchema),
    config,
    fetcher,
    accessToken,
  );
}
