'use client';

import type { WhoAmI } from '@cohort-agent/schemas';
import { useEffect, useState } from 'react';
import { type Identity, identityOf } from '@/lib/operator';
import type { Unavailable } from '@/lib/product/stream';

/**
 * Who is signed in, as the node read the token (ADR-010 §1.2).
 *
 * `null` while the first read is in flight, and otherwise the reason there is no
 * identity — which every screen behind the door answers by going back to the
 * sign-in page, the same way `useProduct` does when a stream reports it. The
 * reason is kept rather than collapsed: an account with no role needs an officer
 * in the identity provider, and a token the node refused needs the deployment's
 * issuer settings looked at, and the two screens say so (CTO review of PR #97).
 *
 * The read is the node's and not the dashboard's. The dashboard holds the token
 * and could compose this itself; the whole point of taking it from `whoami` is
 * that the role the screen renders by is the role the **enforcement point**
 * resolved from the claim the signed pack points at, so a control the console
 * draws is never one the node answers 403 to.
 */
export type WhoAmIRead = { identity: Identity } | { unavailable: Unavailable } | null;

/**
 * Re-exported from `lib/operator`, where it has to live.
 *
 * It is a pure projection of the node's `whoami` onto the console's `Identity`
 * and the Overview renders on the **server** (SUP-1387), which cannot call a
 * function exported from a `'use client'` module at all — Next answers that with
 * a 500 rather than with a type error, so the page is where it was found.
 */
export { identityOf } from '@/lib/operator';

/**
 * @param refreshKey Any value a caller changes to ask for one more read now.
 *
 * The thirty-second poll is what this hook is for and it stays the rule; this is
 * the one case where waiting for it would leave a screen contradicting the node.
 * The organization screen's private download is drawn behind a gate computed from
 * `auth_time`, and the node refusing that download with `stale-auth` **is** the
 * answer the next poll would have produced — so the caller bumps this rather than
 * holding a second, staler idea of who is signed in (SUP-1447).
 */
export function useWhoAmI(source = '/api/whoami', refreshKey: unknown = 0): WhoAmIRead {
  const [read, setRead] = useState<WhoAmIRead>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refreshKey` is not read in the effect and is not meant to be — a dependency nothing uses is how a caller says *run this again*, and dropping it would silently remove the one re-read that is not on the timer
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const response = await fetch(source, { cache: 'no-store' });
        if (!live) return;
        if (!response.ok) {
          setRead({ unavailable: await unavailableOf(response) });
          return;
        }
        setRead({ identity: identityOf((await response.json()) as WhoAmI) });
      } catch {
        // The route itself did not answer, which is this container and not the
        // node; the screen waits rather than sending anybody to a door.
        if (live) setRead({ unavailable: 'unreachable' });
      }
    };
    void load();
    /* The access token lives five minutes and the server refreshes it silently
       (ADR-010 §1.5); what this re-read is for is the other end of that — the
       minute it stops being possible, and the countdown the header shows. */
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [source, refreshKey]);

  return read;
}

/**
 * Which reason a refusal from `/api/whoami` is.
 *
 * The route relays the node's own `reason`, so this reads it rather than guessing
 * from the status: `no-role` is an account an officer can grant a role to,
 * `provider-unattested` is the provider's own deployment not being the approved
 * version (ADR-010 §6), and everything else at 401/403 is the deployment and the
 * provider disagreeing. A 503 with no reason on it is the node not answering at
 * all, which is not about the person.
 *
 * The body is read before the status is looked at, which is the fix SUP-1422
 * needed: `provider-unattested` is relayed as a 503, and a function that answered
 * the status first told everybody the provider had not answered — about a
 * provider that had answered and published the wrong version.
 */
async function unavailableOf(response: Response): Promise<Unavailable> {
  try {
    const body = (await response.json()) as { reason?: unknown };
    if (body.reason === 'no-role') return 'no-role';
    if (body.reason === 'no-session') return 'signed-out';
    if (body.reason === 'provider-unattested') return 'provider-unattested';
  } catch {
    // No body to read; the status is all there is.
  }
  return response.status === 401 || response.status === 403 ? 'rejected' : 'unreachable';
}
