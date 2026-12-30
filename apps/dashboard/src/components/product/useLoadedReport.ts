'use client';

import { useEffect, useState } from 'react';

import { matchReport, type SessionUnderVerify, type VerifyReportRead } from '@/lib/verify-report';

/**
 * Where a loaded report is kept: this tab, for as long as it is open.
 *
 * `sessionStorage` rather than `localStorage` so a report does not outlive the
 * window a reader loaded it in, and rather than React state alone because the
 * verdict and its transcript are two routes (`/receipts` and
 * `/receipts/transcript`, SUP-1339) and a reader who follows the link from one to
 * the other must not have to load the report again. Nothing is sent anywhere: the
 * node never sees it, and a reload of a different session drops it (below).
 */
const STORAGE_KEY = 'cohort-agent.verify-report';

export interface LoadedReport {
  /** The report, when one is loaded **and** it is a verdict over this session. */
  report: VerifyReportRead | null;
  load: (raw: unknown) => void;
  clear: () => void;
}

/**
 * The `verify` report a reader loaded into this browser (SUP-1355).
 *
 * The **raw** JSON is what is kept, and the match against the session is redone on
 * every render rather than once at load: a tab left open across a redeploy is now
 * watching a different session, and a report that was a verdict over the old one
 * must stop being rendered the moment the node starts serving the new one. Keeping
 * the parsed verdict instead would leave yesterday's VERIFIED over today's
 * receipts, which is the one failure this whole screen exists to prevent.
 *
 * `session` is `null` until the first read of the node arrives, and a report is
 * held but not rendered until it can be checked against something.
 */
export function useLoadedReport(session: SessionUnderVerify | null): LoadedReport {
  const [raw, setRaw] = useState<unknown>(null);

  // The browser's own store, read after mount: the server renders no report, so
  // the first client render must not either (hydration).
  useEffect(() => {
    /* Every access is guarded, not only the write: a browser with site data
       blocked, and a page in a sandboxed iframe, throw on `sessionStorage`
       itself — and a receipts screen that fell over on the way to reading an
       optional report would lose the receipts, which are the screen. */
    try {
      const stored = window.sessionStorage.getItem(STORAGE_KEY);
      if (stored !== null) setRaw(JSON.parse(stored));
    } catch {
      forget();
    }
  }, []);

  const match = raw === null || session === null ? null : matchReport(raw, session);

  return {
    report: match !== null && 'report' in match ? match.report : null,
    load: (loaded) => {
      setRaw(loaded);
      try {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
      } catch {
        // A report too large for the store, or a browser with none: it is still
        // on this screen, it just will not survive the link to the transcript.
      }
    },
    clear: () => {
      setRaw(null);
      forget();
    },
  };
}

/** Drops the stored report, where there is a store and it lets us. */
function forget(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // No store, or no access to it: there is nothing kept to drop.
  }
}
