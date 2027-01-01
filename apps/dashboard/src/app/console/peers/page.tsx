import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LivePeers } from '@/components/operator/LivePeers';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readConsolePeers } from '@/server/console-peers';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * Who may ask this organization anything — applied, not proposed (ADR-010 §4.4,
 * SUP-1419).
 *
 * The node half has been here since SUP-1381: `inspect`, `apply`, the applied
 * trust generation the gate pulls, and `verify` reading the applied section. What
 * was missing was the screen, and `/console/peers` was a 404 on every board —
 * found by QA on the live `0.2.1` stand while filming SUP-1385, which is the only
 * reason a released listing had an endpoint nobody could reach.
 *
 * ## Read on the server, re-read in the browser
 *
 * The first document is read here, where the chart put the node's address and
 * where the session's access token already is, so the screen opens on the trust
 * that is in force rather than on a skeleton. Every re-read after that is the
 * browser's, through `/api/console/peers`, because what makes one necessary
 * happened in the browser: a generation that was just applied, a 409 saying it
 * had already moved, or an apply whose answer was lost.
 *
 * ## No provider is a redirect here, and not the read-only product
 *
 * `/console` keeps the ADR-009 console for a deployment whose pack names no
 * identity provider, because that is the screen that gets filmed and it has the
 * peer table on it. This path did not exist before this release, so there is
 * nothing for such a deployment to keep: it goes to the sign-in it does not have,
 * exactly as `/console/sources` and `/console/settings` do.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function ConsolePeersPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/peers');

  try {
    const [who, peers, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsolePeers(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    /* Either read failing is the node and not the person, and the product already
       has a screen that says so. A page that drew the console chrome around an
       empty list would be claiming this organization has approved nobody. */
    if (who === null || peers === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="peers"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          <LivePeers
            identity={identity}
            initial={peers}
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/peers')}`}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
