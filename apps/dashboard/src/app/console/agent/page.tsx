import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LiveAgentSettings } from '@/components/operator/LiveAgentSettings';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readConsoleSettings } from '@/server/console-settings';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * The agent's own settings: the model endpoint and the sampling numbers
 * (ADR-010 §5.2, SUP-1405).
 *
 * ## Read on the server, re-read in the browser
 *
 * The settings in force are read here, where the chart put the node's address and
 * where the session's access token already is, so the screen opens on the
 * document that is running rather than on a skeleton. Every re-read after that is
 * the browser's, through `/api/console/settings`, because what makes one
 * necessary is something that happened in the browser: a generation the node says
 * has moved, or one that was just applied.
 *
 * A failed read is the "node unreachable" screen and a reload is the retry —
 * never the loading skeleton, which on a page that does not re-fetch on a tick
 * would wait for an answer that is not coming.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function ConsoleAgentPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  /* A deployment whose pack names no identity provider has no operator console
     at all — it is the read-only product of ADR-009, and the sign-in page says so
     and offers the console it does have. */
  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/agent');

  try {
    const [who, settings, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsoleSettings(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    /* Either read failing is the node and not the person. A page that drew the
       console chrome around an empty document would be claiming this organization
       is running settings with nothing in them. */
    if (who === null || settings === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="agent"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          <LiveAgentSettings
            identity={identity}
            initial={settings}
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/agent')}`}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
