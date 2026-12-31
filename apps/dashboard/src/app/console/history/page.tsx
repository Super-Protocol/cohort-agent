import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { ConsoleShell } from '@/components/operator/ConsoleShell';
import { HistoryPage } from '@/components/operator/HistoryPage';
import { ProductUnavailable } from '@/components/product/ProductUnavailable';
import { generationsOf, rollbackSlotsOf } from '@/lib/boundary-draft';
import { identityOf, may, movedLabelOf } from '@/lib/operator';
import { formatMoment } from '@/lib/product/compose';
import { loadDashboardConfig } from '@/server/config';
import { readConsoleBoundary } from '@/server/console-boundary';
import { readNodeFacts } from '@/server/facts';
import { isNodeRefused } from '@/server/node-source';
import { readOrganizationName } from '@/server/organization';
import { SESSION_COOKIE, sessionContext } from '@/server/session';
import { readWhoAmI } from '@/server/whoami';

/**
 * Every generation of the boundary this node has served (ADR-010 §2.6, §3.8).
 *
 * The other half of "applied, not proposed": a console that can change the rule
 * has to show every change it made, from the same records an auditor would read.
 * Each row is one entry of the node's own chain — `change.generation`,
 * `policy.previous_hash`, `policy.hash`, `actor.role` and the time — with the
 * display name resolved out of the deployment's private store, because the
 * published receipt carries a hash of the account and no name (§2.3).
 *
 * ## Read once, on the server
 *
 * Like the Overview and for the same reason: a change history moves when somebody
 * applies something, which on this surface is an act with a confirmation screen in
 * front of it, not a thing that happens on a tick. A failed read is therefore the
 * "node unreachable" screen and a reload is the retry — never the loading
 * skeleton, which on a page that does not re-fetch would wait for an answer that
 * is not coming.
 *
 * ## The rollback control, and when it is not drawn
 *
 * Rolling back is **applying an earlier sentence again** — a new generation, a new
 * signature, a new receipt — so the control is a link into the boundary editor
 * with that generation's sentence in the draft, where the officer reviews the
 * diff and the hash before anything is applied. The sentence of an older
 * generation is walked back through the moves the node recorded between each pair
 * of generations (`slotsAtOf`), and a generation that walk cannot reach gets no
 * control at all: a rollback offered from a reconstruction with a hole in it
 * would put a sentence on screen that no generation ever was.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SIGN_IN_STATE = { 'no-role': 'noRole', rejected: 'rejected' } as const;

export default async function ConsoleHistoryPage() {
  const config = loadDashboardConfig();
  const context = await sessionContext((await cookies()).get(SESSION_COOKIE)?.value, config);

  /* A deployment whose pack names no identity provider keeps no applied state and
     has no change history to show; the sign-in page says what console it does
     have (the same answer the Overview gives). */
  if (context.provider === null) redirect('/sign-in');
  if (context.accessToken === undefined) redirect('/sign-in?next=/console/history');

  try {
    const [who, boundary, organizationName, facts] = await Promise.all([
      readWhoAmI(config, context.accessToken),
      readConsoleBoundary(config, context.accessToken),
      readOrganizationName(config),
      readNodeFacts(config, context.accessToken),
    ]);
    if (who === null || boundary === null) return <ProductUnavailable reason="unreachable" />;

    const identity = identityOf(who);
    const history = boundary.history ?? [];
    const generations = generationsOf(history, boundary.generation ?? 0, { label: movedLabelOf, moment: formatMoment });
    const evidenceDigest = facts?.standards.rats?.evidenceDigest;
    return (
      <div className="h-dvh min-h-dvh">
        <ConsoleShell
          identity={identity}
          organizationName={organizationName ?? identity.provider}
          {...(evidenceDigest === undefined ? {} : { evidenceDigest })}
          active="history"
          signOutHref="/auth/logout"
          hrefs={{
            home: '/',
            overview: '/console/overview',
            boundary: '/console',
            sessions: '/sessions',
            receipts: '/receipts',
          }}
        >
          <HistoryPage
            identity={identity}
            generations={generations}
            signInHref={`/auth/login?prompt=login&next=${encodeURIComponent('/console/history')}`}
            /* Only for the role that may apply one, and only for a generation
               whose sentence a draft can actually open (`rollbackSlotsOf`). */
            rollbackHrefs={
              may(identity.role, 'boundary.apply') && boundary.editable !== false
                ? Object.fromEntries(
                    generations
                      .filter(
                        (entry) =>
                          entry.current !== true &&
                          rollbackSlotsOf(boundary.slots, history, entry.generation) !== undefined,
                      )
                      .map((entry) => [entry.generation, `/console?rollback=${entry.generation}`]),
                  )
                : {}
            }
          />
        </ConsoleShell>
      </div>
    );
  } catch (cause) {
    if (isNodeRefused(cause)) redirect(`/sign-in?state=${SIGN_IN_STATE[cause.refusal]}`);
    throw cause;
  }
}
