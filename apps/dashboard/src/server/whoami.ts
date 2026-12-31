import { type WhoAmI, whoamiSchema } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { readDocument } from './node-source';

/**
 * `GET /internal/console/whoami`, read with the session's own access token.
 *
 * The one document on this surface that is about the person rather than about the
 * node, and it is still the node's answer: every field on it is derived from the
 * token the node verified and from the pack it started with (ADR-010 §1.2).
 *
 * `null` where the node did not answer. A 401 or a 403 is **not** `null`: it is
 * `NodeRefused`, thrown, because the answer a person needs for those is a screen
 * in front of the door and not an empty panel (CTO review of PR #97).
 */
export async function readWhoAmI(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<WhoAmI | null> {
  return await readDocument(
    new URL('/internal/console/whoami', config.nodeUrl),
    whoamiSchema.parse.bind(whoamiSchema),
    config,
    fetcher,
    accessToken,
  );
}
