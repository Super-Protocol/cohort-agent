import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LiveSources } from '@/components/operator/LiveSources';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readConsoleSettings, readDataSources } from '@/server/console-settings';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * Where the records come from, and the one dataset the agent reads (ADR-010
 * §5.3, SUP-1405).
 *
 * Two documents, and the difference between them is the role split this screen
 * is about. `GET /internal/console/settings` says what is **bound** and every
 * role may read it; `GET /internal/console/data-sources` is the list behind the
 * control and is an **operator's**, because the node answers it by asking the
 * records server over MCP. A viewer therefore lands on this page, reads what is
 * bound, and is told in one sentence whose the list is — rather than meeting a
 * door their sign-in is working at.
 *
 * The records server card is drawn from `GET /internal/console/facts` and names
 * what that server says it is and which tools it advertises. Not its URL: the
 * address is part of the measured Pod spec, the node serves no field for it, and
 * a console that printed one would be printing something it had made up.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function ConsoleSourcesPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/sources');

  try {
    const [who, settings, sources, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsoleSettings(config, context.accessToken),
      readDataSources(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    if (who === null || settings === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    const mcp = facts?.standards.mcp ?? null;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="sources"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          <LiveSources
            identity={identity}
            initial={settings}
            initialSources={sources}
            {...(mcp === null
              ? {}
              : {
                  server: {
                    name: mcp.server,
                    ...(mcp.serverVersion === undefined ? {} : { version: mcp.serverVersion }),
                    tools: mcp.tools,
                  },
                })}
            boundaryHref="/console"
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/sources')}`}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
