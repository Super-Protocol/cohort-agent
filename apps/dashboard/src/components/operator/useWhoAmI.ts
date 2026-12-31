'use client';

import type { WhoAmI } from '@cohort-agent/schemas';
import { useEffect, useState } from 'react';
import type { Identity } from '@/lib/operator';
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

export function useWhoAmI(source = '/api/whoami'): WhoAmIRead {
  const [read, setRead] = useState<WhoAmIRead>(null);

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
  }, [source]);

  return read;
}

/**
 * `whoami` as the console's own `Identity`.
 *
 * The two derived numbers are derived here and not served: minutes are what the
 * header and the step-up note read, and a node that served a countdown would be
 * serving a value that is stale the instant it is written (SUP-1313's rule — the
 * node serves receipts, the glossary serves sentences).
 */
export function identityOf(who: WhoAmI, now: number = Date.now()): Identity {
  return {
    name: who.displayName ?? who.subjectHash.slice('sha256/'.length, 'sha256/'.length + 12),
    role: who.role,
    provider: who.provider,
    subjectHash: who.subjectHash,
    authenticatedMinutesAgo:
      who.authTime === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, Math.floor((now - Date.parse(who.authTime)) / 60_000)),
    expiresInMinutes: Math.floor((Date.parse(who.expiresAt) - now) / 60_000),
  };
}

/**
 * Which reason a refusal from `/api/whoami` is.
 *
 * The route relays the node's own `reason`, so this reads it rather than guessing
 * from the status: `no-role` is an account an officer can grant a role to, and
 * everything else at 401/403 is the deployment and the provider disagreeing. A 503
 * is the node not answering at all, which is not about the person.
 */
async function unavailableOf(response: Response): Promise<Unavailable> {
  if (response.status === 503) return 'unreachable';
  try {
    const body = (await response.json()) as { reason?: unknown };
    if (body.reason === 'no-role') return 'no-role';
    if (body.reason === 'no-session') return 'signed-out';
  } catch {
    // No body to read; the status is all there is.
  }
  return response.status === 401 || response.status === 403 ? 'rejected' : 'unreachable';
}
