import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { OverviewPage } from '@/components/operator/OverviewPage';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { identityOf } from '@/lib/operator';
import { standardFactsOf } from '@/lib/standards';
import { loadDashboardConfig } from '@/server/config';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';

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
 * ## What it does not draw
 *
 * The three figures the design opens the page with — boundary in force, peers
 * approved, sessions recorded — are deliberately absent until there is something
 * true to put in them: the first is a **generation**, which exists once the node
 * keeps the sealed state of ADR-010 §3 (SUP-1380), and a page that showed `0`
 * there would be claiming a history this node does not have. The evidence digest
 * is on the nav's own foot, where this console has always carried it.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Which `?state=` the sign-in page draws, per refusal (`useProduct` has the same table). */
const SIGN_IN_STATE = { 'no-role': 'noRole', rejected: 'rejected' } as const;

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
    const [who, facts, organizationName] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readNodeFacts(config, context.accessToken),
      readOrganizationName(config),
    ]);
    /* The node did not answer at all, which is not about the person: the screen
       the product already has for that says so and waits, rather than sending
       somebody to a door whose own `unreachable` is about the identity provider. */
    if (who === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="overview"
          /* Only the screens this release serves. A nav item with nowhere to go
             is not drawn, which is the rule SUP-1344 left behind. */
          hrefs={{ home: '/', boundary: '/console', sessions: '/sessions', receipts: '/receipts' }}
        >
          <OverviewPage
            identity={identity}
            /* The node answered and served nothing is not the same as a node that
               did not answer: the first is a table of absences, the second has no
               table. The pane then says what it is waiting for. */
            facts={facts === null ? [] : standardFactsOf(facts)}
            loading={facts === null}
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
