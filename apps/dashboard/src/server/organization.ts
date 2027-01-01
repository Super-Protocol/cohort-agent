import { type NodeIdentityView, publicNodeStatusSchema } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { readDocument } from './node-source';

/**
 * Who this deployment says it is, on a screen drawn before anybody is signed in.
 *
 * Out of the gate's public status page, which is the one document about this
 * deployment that needs no token — everything in it comes from the officer's
 * signed pack, so the sign-in page is titled from something that was approved
 * rather than from an environment variable.
 *
 * Two fields of it are read in front of the door: the display name, and the
 * `hostname` the node attests on — which is where the documents that need no
 * sign-in actually are, and therefore where the one public button on that screen
 * points (SUP-1418). One read for both, because two reads of one document are two
 * answers to one question.
 *
 * `null` where the gate did not answer: a sign-in page that waited for this would
 * be a door that does not open while a Pod is starting.
 */
export async function readOrganizationIdentity(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
): Promise<NodeIdentityView | null> {
  const status = await readDocument(
    new URL('/public/status', config.gateUrl),
    publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
    config,
    fetcher,
  );
  return status?.identity ?? null;
}

/**
 * What to call this organization, from the same document.
 *
 * `trust.boundary.displayName` as the pack holds it, and the screens that need
 * only the name say so by asking for only the name.
 */
export async function readOrganizationName(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  return (await readOrganizationIdentity(config, fetcher))?.displayName ?? null;
}
