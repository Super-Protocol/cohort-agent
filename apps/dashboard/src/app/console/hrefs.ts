import type { NavKey } from '@/components/operator/ConsoleShell';

/**
 * Where each screen of the console is, for the nav every page of it draws.
 *
 * One map rather than a copy per page, because the rule it encodes is a rule
 * about the whole console: **a nav item with nowhere to go is not drawn**
 * (SUP-1344), so the set of keys here is exactly the set of screens this release
 * serves — and the next page to land adds its key once. A copy per page is how
 * three of them ended up disagreeing about whether the peers screen exists —
 * which `0.2.1` shipped as a nav item that was never drawn and an
 * `/console/peers` that answered 404 (SUP-1419).
 *
 * `boundary` is `/console` and not `/console/boundary`: that path is the console's
 * own landing screen and has been since ADR-009, and a deployment with no
 * identity provider still gets the read-only product there.
 *
 * `sessions` is `/console/sessions` and no longer `/sessions` (SUP-1420). The
 * two are different screens and always were: `/sessions` is the read-only
 * product's own list, which a deployment with no provider still lands on, and
 * this one is the list with the start, the stop and the re-run on it. A nav item
 * inside the console that led out of it was the only way to reach the operator's
 * half of the product by not reaching it.
 */
export const CONSOLE_HREFS: Partial<Record<NavKey | 'home', string>> = {
  home: '/',
  overview: '/console/overview',
  boundary: '/console',
  history: '/console/history',
  peers: '/console/peers',
  sources: '/console/sources',
  agent: '/console/agent',
  settings: '/console/settings',
  sessions: '/console/sessions',
  receipts: '/receipts',
};

/** Which `?state=` the sign-in page draws, per refusal (the Overview's table). */
export const SIGN_IN_STATE = {
  'no-role': 'noRole',
  rejected: 'rejected',
  'provider-unattested': 'providerUnattested',
} as const;
