'use client';

import type { WhoAmI } from '@cohort-agent/schemas';
import { useEffect, useState } from 'react';

import type { Identity } from '@/lib/operator';

/**
 * Who is signed in, as the node read the token (ADR-010 §1.2).
 *
 * `null` while the first read is in flight, and `'signed-out'` once the console
 * has no session — which every screen behind the door answers by going back to
 * the sign-in page, the same way `useProduct` does when a stream reports it.
 *
 * The read is the node's and not the dashboard's. The dashboard holds the token
 * and could compose this itself; the whole point of taking it from `whoami` is
 * that the role the screen renders by is the role the **enforcement point**
 * resolved from the claim the signed pack points at, so a control the console
 * draws is never one the node answers 403 to.
 */
export type WhoAmIRead = { identity: Identity } | 'signed-out' | null;

export function useWhoAmI(source = '/api/whoami'): WhoAmIRead {
  const [read, setRead] = useState<WhoAmIRead>(null);

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const response = await fetch(source, { cache: 'no-store' });
        if (!live) return;
        if (!response.ok) {
          setRead('signed-out');
          return;
        }
        setRead({ identity: identityOf((await response.json()) as WhoAmI) });
      } catch {
        if (live) setRead('signed-out');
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
