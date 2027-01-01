/**
 * Where a node publishes what needs no sign-in (ADR-010 §3.8, SUP-1418).
 *
 * Two hostnames, and the difference between them is the whole of this file. The
 * board is a console: every page of it is behind the door, `viewer` included, and
 * `console-gate.ts` redirects a signed-out browser off `/receipts`, `/sessions`
 * and `/verify` alike. The node's own hostname is the protocol surface, and three
 * things on it are served to anybody who asks — the receipt bundle of every
 * session it published, the organization ledger, and the identity document a peer
 * reads before it trusts anything here.
 *
 * So a screen that offers the proofs to a reader with no session has to send them
 * to the **node**, on the hostname its own signed pack names (`identity.hostname`
 * of the gate's public status page). A path on this origin is a login.
 *
 * The receipt index is what the button points at, and not the ledger beside it:
 * the promise above the button is that anybody can check a session, and this is
 * the document a check starts from — `verify --from <hosts>` resolves a session
 * out of exactly this list (`apps/verify`, `docs/verify-a-session.md`).
 */

/** The node's public receipt index: `{ "sessions": [...] }`, newest first. */
export const PUBLIC_RECEIPTS_PATH = '/.well-known/cohort-agent/receipts';

/** The hostname a screen names, and the URL its button carries. */
export interface PublicProofs {
  hostname: string;
  href: string;
}

/**
 * The node's public receipt index on `hostname`.
 *
 * `https` without asking, because the hostname is the one the node attests on:
 * it is the trust domain of its SPIFFE id and the host a peer pins a channel to,
 * and there is no deployment of this listing that serves it in clear.
 */
export function publicProofsOf(hostname: string): PublicProofs {
  return { hostname, href: new URL(PUBLIC_RECEIPTS_PATH, `https://${hostname}`).toString() };
}
