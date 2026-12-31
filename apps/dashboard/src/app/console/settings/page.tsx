import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LiveOrganization } from '@/components/operator/LiveOrganization';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readConsoleSettings, readLedger } from '@/server/console-settings';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * The organization and its keys (ADR-010 §5.4, §5.5, SUP-1405).
 *
 * Two documents, because the settings document carries everything about this
 * organization except the one thing a reader comes to this screen for: which key
 * it signs with. That is in `GET /internal/console/ledger` — `signingKid`,
 * `retiredSigningKids`, and the `key.rotated` records that date each succession —
 * and the chain being the source is the point: a console that dated a key from
 * anywhere else would be dating a succession nobody recorded.
 *
 * The ledger read is allowed to fail on its own: the key card is then absent,
 * like every other absent document on this surface, and the rest of the screen is
 * the rest of the screen. A key card drawn with a blank in it would be claiming an
 * organization whose chain this page could not read.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function ConsoleSettingsPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/settings');

  try {
    const [who, settings, ledger, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsoleSettings(config, context.accessToken),
      readLedger(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    if (who === null || settings === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="settings"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          <LiveOrganization
            identity={identity}
            initial={settings}
            initialLedger={ledger}
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/settings')}`}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
