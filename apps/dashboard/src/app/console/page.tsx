import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LiveBoundary } from '@/components/operator/LiveBoundary';
import { LiveConsole } from '@/components/product/LiveConsole';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readConsoleBoundary } from '@/server/console-boundary';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';

/**
 * The boundary: the sentence this organization is running, and — for an officer
 * on a deployment that applies changes — the one flow this release exists for
 * (ADR-010 §2, SUP-1400).
 *
 * ## Two deployments, and the first one is unchanged
 *
 * A pack that names no identity provider has no door, no roles and no applied
 * state, and ADR-010's last consequence is that such a deployment behaves exactly
 * as it did before stage 2. That is the recording stand, and this page still
 * renders the read-only console of ADR-009 for it, with the peer table and the
 * sessions list on it. Nothing below that branch runs there.
 *
 * A pack that names one gets the operator console: the same sentence, inside the
 * console's own chrome, with the editor mounted on the node's `preview` and
 * `apply` for the role that may use it and read-only for the two that may not
 * (§1.4). Which of the two a person sees is the node's answer to their token and
 * never this page's guess at it — `whoami` is read before anything is drawn, and
 * the node refuses the write again anyway.
 *
 * ## Read on the server, re-read in the browser
 *
 * The first boundary is read here, where the chart put the node's address and
 * where the session's access token already is, so the screen opens on the set
 * that is running rather than on a skeleton. Every re-read after that is the
 * browser's, through `/api/console/boundary`, because what makes it necessary is
 * something that happened in the browser: a base hash the node says has moved, or
 * a generation that was just applied.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Which `?state=` the sign-in page draws, per refusal (the Overview's table). */
const SIGN_IN_STATE = { 'no-role': 'noRole', rejected: 'rejected' } as const;

export default async function ConsolePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  /* No provider: the read-only product of ADR-009, exactly as it was. This is
     the one page of the console that must not redirect such a deployment to a
     sign-in it does not have — it is the screen that gets filmed. */
  if (context.provider === null) {
    return (
      <div className="h-dvh min-h-dvh">
        <LiveConsole view="boundary" />
      </div>
    );
  }
  if (context.accessToken === undefined) redirect('/sign-in?next=/console');

  try {
    const [who, boundary, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsoleBoundary(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    /* Either read failing is the node and not the person, and the product
       already has a screen that says so. A page that drew the console chrome
       around an empty boundary would be claiming this organization is running a
       set with no rules in it. */
    if (who === null || boundary === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    /* `Number('')` is `0`, so an empty `?rollback=` would open a draft of
       generation 0 for anybody whose role may apply one. A parameter with no
       value asks for nothing. */
    const requested = (await searchParams).rollback;
    const rollback = typeof requested === 'string' && requested !== '' ? Number(requested) : Number.NaN;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="boundary"
          signOutHref="/auth/logout"
          hrefs={{
            home: '/',
            overview: '/console/overview',
            history: '/console/history',
            sessions: '/sessions',
            receipts: '/receipts',
          }}
        >
          <LiveBoundary
            identity={identity}
            initial={boundary}
            {...(Number.isInteger(rollback) && rollback >= 0 ? { rollbackTo: rollback } : {})}
            historyHref="/console/history"
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
