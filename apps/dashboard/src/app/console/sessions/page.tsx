import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { LiveSessions } from '@/components/operator/LiveSessions';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { loadDashboardConfig } from '@/server/config';
import { readRoomSessionId, readSessionList, readSessionTemplate } from '@/server/console-sessions';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * Running something, which is the operator's half of the product (ADR-010 §5.1,
 * SUP-1403 endpoints, SUP-1420 mount).
 *
 * Two documents, and the difference between them is what each is for. `GET
 * /internal/console/sessions` is the list — a row per receipt store this node
 * holds, which since stage 2 is many: the bootstrap act's, every session an
 * operator started here, and every session a caller announced in a hello and this
 * node filed its own half of. `GET /internal/console/sessions/template` is what a
 * start may be built out of, and it is the node's answer rather than this
 * console's guess at it: the classes the signed entity set declares, the output
 * kinds a permit policy of the set in force names, the peers the pack approves and
 * the criterion ids the published vocabulary carries — the very four a start is
 * checked against.
 *
 * Both are read here, on the server, where the chart put the node's address and
 * where the session's access token already is, so the screen opens on the
 * sessions that exist rather than on a skeleton. Every re-read after that is the
 * browser's, through `/api/console/sessions`, because what makes one necessary
 * happens after the page is drawn: a start, a stop, or a row this node gained
 * because a peer opened a session under an id of its own.
 *
 * A template the node did not answer is a screen with the list on it and no
 * start. The one thing a console about signed state may not do is offer a form
 * built from whatever the browser last believed the boundary permitted.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function ConsoleSessionsPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  /* A deployment whose pack names no identity provider has no operator console
     at all — it is the read-only product of ADR-009, whose own sessions list is
     `/sessions` — and the sign-in page says so and offers the console it does
     have. */
  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/sessions');

  try {
    const [who, list, template, organizationName, facts, roomSessionId] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readSessionList(config, context.accessToken),
      readSessionTemplate(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
      readRoomSessionId(config, context.accessToken),
    ]);
    /* The list failing is the node and not the person, and the product already
       has a screen that says so: a console drawn around an empty list would be
       claiming this organization has taken part in nothing. */
    if (who === null || list === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="sessions"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          <LiveSessions
            identity={identity}
            initial={list}
            initialTemplate={template}
            {...(roomSessionId === null ? {} : { roomSessionId })}
            boundaryHref="/console"
            roomHref="/"
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/sessions')}`}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
