import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { OverviewPage } from '@/components/operator/OverviewPage';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { standardFactsOf } from '@/lib/standards';
import { loadDashboardConfig } from '@/server/config';
import { readSessionList } from '@/server/console-sessions';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';
import { CONSOLE_HREFS, SIGN_IN_STATE } from '../hrefs';

/**
 * The console's Overview — the one canonical place the standards live
 * (SUP-1387, design SUP-1377/1389).
 *
 * Denis asked on 2026-12-31 that the standards this product is built on be
 * visible in it, "but reasonably"; this is the half of the CTO's answer that is a
 * screen. Every row of its table is a fact this node serves about itself
 * (`GET /internal/console/facts`, ADR-010 §9), turned into words here by
 * `standardFactsOf` — the node serves the tool names and the receipt count, the
 * glossary says `3 tools` and `412 receipts`.
 *
 * ## Why this page is read once and not streamed
 *
 * Every other product screen subscribes to `/api/product`, which re-reads five
 * documents per tick. These facts are not of that kind: a library version cannot
 * change inside a process, the pack is signed, and asking the records server what
 * tools it advertises is a request to another container — on a one-second tick
 * that would be a poll nobody reads, against a server whose only other caller is
 * the agent. So the page reads once, on the server, where the chart put the
 * node's address and where the token already is.
 *
 * Reading once is also what decides what this page does with a read that failed:
 * there is no later tick to fix it, so a failed read is the "node unreachable"
 * screen and a reload is the retry. It is never the loading skeleton, which on a
 * page that does not re-fetch would wait for an answer that is not coming.
 *
 * ## The figures, one at a time
 *
 * The three figures the design opens the page with — boundary in force, peers
 * approved, sessions recorded — were absent until there was something true to put
 * in each: a page that showed `0` under a label the node serves no count for
 * would be claiming a history this node does not have (SUP-1344). **Sessions
 * recorded** is filled here, because a node now holds a row per session rather
 * than one: the bootstrap act's, every session an operator started from the
 * console, and every session a caller announced in a hello (ADR-010 §5.1,
 * SUP-1420). The other two stay absent and are each their own issue's to fill.
 *
 * A sessions read that failed leaves the figure absent rather than showing zero,
 * for the same reason: this page does not re-fetch, so the one honest thing to do
 * with a count nobody answered is not to print one. The evidence digest is on the
 * nav's own foot, where this console has always carried it.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Which `?state=` the sign-in page draws, per refusal (`useProduct` has the same table). */
export default async function ConsoleOverviewPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  /* A deployment whose pack names no identity provider has no operator console
     at all — it is the read-only product of ADR-009, and the sign-in page says so
     and offers the console it does have. The layout's own guard lets such a
     deployment through every page, so this screen is where that is answered. */
  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/overview');

  try {
    const [who, facts, organizationName, sessions] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readNodeFacts(config, context.accessToken),
      readOrganizationName(config),
      readSessionList(config, context.accessToken),
    ]);
    /* The node did not answer, which is not about the person: the screen the
       product already has for that says so, rather than sending somebody to a
       door whose own `unreachable` is about the identity provider.

       Both reads, and `facts` for a reason the first version of this page got
       wrong (CTO review of PR #99): a page that renders once and never re-fetches
       cannot say *"asking the node what it is running"* about a read that has
       already failed — the skeleton would breathe there forever, which is the one
       thing `Pending` was written not to be. The loading state belongs to a
       screen that is still waiting, and this one is not; a reload is the retry. */
    if (who === null || facts === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="overview"
          signOutHref="/auth/logout"
          hrefs={CONSOLE_HREFS}
        >
          {/* A node that answered and serves nothing for a standard is a table of
              absences, which is a table; a node that did not answer has no table
              at all and is the screen above. */}
          <OverviewPage
            identity={identity}
            facts={standardFactsOf(facts)}
            {...(sessions === null ? {} : { deployment: { sessions: String(sessions.sessions.length) } })}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
