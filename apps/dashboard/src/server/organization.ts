import { publicNodeStatusSchema } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { readDocument } from './node-source';

/**
 * What to call this organization on a screen drawn before anybody is signed in.
 *
 * Out of the gate's public status page, which is the one document about this
 * deployment that needs no token — the display name in it comes from the officer's
 * signed pack (`trust.boundary.displayName`), so the sign-in page is titled from
 * something that was approved rather than from an environment variable.
 *
 * `null` where the gate did not answer, and the page says "this organization":
 * a sign-in page that waited for a name would be a door that does not open while
 * a Pod is starting.
 */
export async function readOrganizationName(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  const status = await readDocument(
    new URL('/public/status', config.gateUrl),
    publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
    config,
    fetcher,
  );
  return status?.identity.displayName ?? null;
}
